import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { SaxesParser } from "saxes";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { resolveDotnetTarget } from "./dotnet-commands.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const AUDIT_UNAVAILABLE_CODES = ["NU1900", "NU1905"] as const;
const VULNERABILITY_CODES = ["NU1901", "NU1902", "NU1903", "NU1904"] as const;

export type NugetRestoreOutcome = "clean" | "vulnerabilities-found" | "audit-unavailable" | "restore-failed" | "unsupported-sdk" | "tool-error" | "invalid-output" | "source-changed";
export type NugetAuditStatus = "complete" | "unavailable" | "not-run";
export type NugetRestoreOptions = { repositoryPath: string; targetPath: string; nugetConfigPath: string; requireTrustedSigners?: boolean; timeoutMs?: number };
export type NugetRestoreRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
export type NugetRestoreResult = {
  targetPath: string;
  nugetConfigPath: string;
  sdkVersion?: string;
  packageSourceCount: number;
  mappedSourceCount: number;
  auditSourceCount: number;
  signaturePolicy: "not-required" | "enforced";
  trustedSignerCount: number;
  commands: { operation: "sdk-version" | "restore"; args: string[]; exitCode: number | null; outputFile?: string; lineCount?: number }[];
  restoreExitCode: number | null;
  auditStatus: NugetAuditStatus;
  vulnerabilityWarningCodes: string[];
  advisoryDataWarningCodes: string[];
  outcome: NugetRestoreOutcome;
  passed: boolean;
  sourceFingerprint: string;
  sourceStable: boolean;
  summary: string;
};

type NugetConfigPolicy = { packageSourceCount: number; mappedSourceCount: number; auditSourceCount: number; signaturePolicy: "not-required" | "enforced"; trustedSignerCount: number };
type CommandExecution = { result?: CommandRunResult; output?: string; failure?: "tool-error" | "invalid-output" };


function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function configPolicy(text: string, requireTrustedSigners: boolean): NugetConfigPolicy {
  const parser = new SaxesParser({ xmlns: false });
  const stack: string[] = [];
  const packageSources = new Set<string>();
  const mappedSources = new Set<string>();
  let packageSourceCount = 0;
  let mappedPatternCount = 0;
  let auditSourceCount = 0;
  let signatureValidationMode: string | undefined;
  const signerCertificateCounts: number[] = [];
  let rootSeen = false;
  let hasDoctype = false;
  let parserError: Error | undefined;

  parser.on("error", (error) => { parserError ??= error; });
  parser.on("doctype", () => { hasDoctype = true; });
  parser.on("opentag", (tag) => {
    const name = tag.name.toLowerCase();
    const path = [...stack, name].join("/");
    const attributes = tag.attributes as Record<string, string>;
    stack.push(name);
    if (stack.length > 32) throw new Error("NuGet configuration XML nesting exceeds the safety limit");
    if (stack.length === 1) {
      rootSeen = name === "configuration";
      if (!rootSeen) throw new Error("NuGet configuration must have a configuration root element");
    }
    if (path === "configuration/packagesources/add") {
      const key = attributes.key?.trim().toLowerCase();
      const value = attributes.value?.trim();
      if (!key || !value) throw new Error("NuGet package source entries require key and value attributes");
      packageSources.add(key);
      packageSourceCount++;
    }
    if (path === "configuration/packagesourcemapping/packagesource") {
      const key = attributes.key?.trim().toLowerCase();
      if (!key) throw new Error("NuGet package source mappings require a source key");
      mappedSources.add(key);
    }
    if (path === "configuration/packagesourcemapping/packagesource/package") {
      if (!attributes.pattern?.trim()) throw new Error("NuGet package source mappings require package patterns");
      mappedPatternCount++;
    }
    if (path === "configuration/auditsources/add") {
      const key = attributes.key?.trim();
      const value = attributes.value?.trim();
      if (!key || !value) throw new Error("NuGet audit source entries require key and value attributes");
      auditSourceCount++;
    }
    if (path === "configuration/config/add" && attributes.key?.trim().toLowerCase() === "signaturevalidationmode") {
      signatureValidationMode = attributes.value?.trim().toLowerCase();
    }
    if (path === "configuration/trustedsigners/author" || path === "configuration/trustedsigners/repository") {
      if (!attributes.name?.trim()) throw new Error("NuGet trusted signer entries require a name");
      if (name === "repository" && !/^https:\/\//iu.test(attributes.serviceIndex?.trim() ?? "")) {
        throw new Error("NuGet trusted repository signers require an HTTPS serviceIndex");
      }
      signerCertificateCounts.push(0);
    }
    if (path === "configuration/trustedsigners/author/certificate" || path === "configuration/trustedsigners/repository/certificate") {
      const algorithm = attributes.hashAlgorithm?.trim().toUpperCase();
      const fingerprint = attributes.fingerprint?.trim();
      const expectedLength = algorithm === "SHA256" ? 64 : algorithm === "SHA384" ? 96 : algorithm === "SHA512" ? 128 : 0;
      if (!fingerprint || !expectedLength || !new RegExp(`^[0-9A-F]{${expectedLength}}$`, "iu").test(fingerprint)) {
        throw new Error("NuGet trusted signer certificates require a matching SHA-256, SHA-384, or SHA-512 fingerprint");
      }
      const signerIndex = signerCertificateCounts.length - 1;
      if (signerIndex < 0) throw new Error("NuGet trusted signer certificate has no signer");
      const signerCertificateCount = signerCertificateCounts[signerIndex];
      if (signerCertificateCount === undefined) throw new Error("NuGet trusted signer certificate has no signer");
      signerCertificateCounts[signerIndex] = signerCertificateCount + 1;
    }
  });
  parser.on("closetag", () => { stack.pop(); });
  try { parser.write(text).close(); }
  catch (error) {
    if (error instanceof Error && error.message.startsWith("NuGet trusted")) throw error;
    throw new Error("NuGet configuration is invalid XML");
  }
  if (parserError || hasDoctype || !rootSeen) throw new Error("NuGet configuration is invalid or uses a forbidden document type");
  if (!packageSourceCount) throw new Error("NuGet configuration must declare package sources");
  if (!mappedSources.size || !mappedPatternCount) throw new Error("NuGet configuration must declare package source mappings with package patterns");
  if ([...mappedSources].some((source) => !packageSources.has(source))) throw new Error("NuGet package source mappings must reference declared package sources");
  if (!auditSourceCount) throw new Error("NuGet configuration must declare explicit audit sources");
  const trustedSignerCount = signerCertificateCounts.length;
  const signerPolicyIsValid = signatureValidationMode === "require" && trustedSignerCount > 0 && signerCertificateCounts.every((count) => count > 0);
  if (signatureValidationMode === "require" && !signerPolicyIsValid) {
    throw new Error("NuGet signatureValidationMode=require requires trusted signers with valid certificate fingerprints");
  }
  if (requireTrustedSigners && !signerPolicyIsValid) {
    throw new Error("NuGet trusted signer enforcement requires signatureValidationMode=require and trusted signers with valid certificate fingerprints");
  }
  return {
    packageSourceCount,
    mappedSourceCount: mappedSources.size,
    auditSourceCount,
    signaturePolicy: signerPolicyIsValid ? "enforced" : "not-required",
    trustedSignerCount,
  };
}
async function resolveNugetConfig(repositoryRoot: string, configPath: string, requireTrustedSigners: boolean): Promise<{ path: string; relativePath: string; policy: NugetConfigPolicy }> {
  if (!configPath?.trim() || isAbsolute(configPath) || configPath.includes("\0") || configPath.split(/[\\/]/u).includes("..")) {
    throw new Error("nugetConfigPath must be a repository-relative path without parent traversal");
  }
  const candidate = resolve(repositoryRoot, configPath);
  if (!inside(repositoryRoot, candidate)) throw new Error("nugetConfigPath must stay inside the repository");
  const info = await lstat(candidate);
  if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw new Error("NuGet configuration must be a regular file within the 1 MiB size limit");
  const actualPath = await realpath(candidate);
  if (!inside(repositoryRoot, actualPath)) throw new Error("nugetConfigPath must resolve inside the repository");
  return {
    path: actualPath,
    relativePath: relative(repositoryRoot, actualPath).split(sep).join("/"),
    policy: configPolicy(await readFile(actualPath, "utf8"), requireTrustedSigners),
  };
}

export function createNugetRestoreCommand(target: string, configPath: string): { file: "dotnet"; args: string[] } {
  if (!target?.trim() || target.startsWith("-") || target.includes("\0")) throw new Error("A .NET project or solution target is required");
  if (!configPath?.trim() || configPath.startsWith("-") || configPath.includes("\0")) throw new Error("A NuGet configuration path is required");
  return {
    file: "dotnet",
    args: ["restore", target, "--configfile", configPath, "--locked-mode", "-p:NuGetAudit=true", "-p:NuGetAuditMode=all", "-p:NuGetAuditLevel=low", "--verbosity", "minimal"],
  };
}

function supportsExplicitAuditSources(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version.trim());
  if (!match) return false;
  const [, majorText, minorText, patchText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  const patch = Number(patchText);
  return major > 9 || (major === 9 && (minor > 0 || (minor === 0 && patch >= 100)));
}

async function outputText(result: CommandRunResult): Promise<string> {
  if (result.stdout !== undefined || result.stderr !== undefined) {
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    if (Buffer.byteLength(output) > MAX_OUTPUT_BYTES) throw new Error("NuGet command output exceeded the 8 MiB safety limit");
    return output;
  }
  if (!result.outputFile) throw new Error("NuGet command did not retain output required for audit classification");
  const info = await stat(result.outputFile);
  if (!info.isFile() || info.size > MAX_OUTPUT_BYTES) throw new Error("NuGet command output exceeded the 8 MiB safety limit");
  return readFile(result.outputFile, "utf8");
}

function commandRecord(operation: "sdk-version" | "restore", args: string[], result: CommandRunResult) {
  return {
    operation, args, exitCode: result.exitCode,
    ...(result.outputFile ? { outputFile: result.outputFile } : {}),
    ...(result.lineCount === undefined ? {} : { lineCount: result.lineCount }),
  };
}

function diagnosticCodes(output: string, codes: readonly string[]): string[] {
  const matches = new Set<string>();
  const diagnostic = /(?:warning|error)\s+(NU190[0-5])\s*:/giu;
  for (const match of output.matchAll(diagnostic)) {
    const code = match[1]?.toUpperCase();
    if (code && codes.includes(code)) matches.add(code);
  }
  return [...matches].sort();
}

function summarize(outcome: NugetRestoreOutcome, vulnerabilityCodes: string[], advisoryCodes: string[], restoreExitCode: number | null): string {
  if (outcome === "audit-unavailable") return `NuGet advisory data unavailable (${advisoryCodes.join(", ")})`;
  if (outcome === "vulnerabilities-found") return `NuGet reported vulnerability warnings (${vulnerabilityCodes.join(", ")})`;
  if (outcome === "restore-failed") return `NuGet locked restore failed (exit ${restoreExitCode})`;
  if (outcome === "unsupported-sdk") return "NuGet audit sources require .NET SDK 9.0.100 or later";
  if (outcome === "tool-error") return "The .NET SDK command could not be run";
  if (outcome === "invalid-output") return "NuGet command output could not be classified safely";
  if (outcome === "source-changed") return "NuGet restore changed repository source files";
  return "NuGet locked restore completed with no reported vulnerabilities";
}

const runCommand: NonNullable<NugetRestoreRuntime["run"]> = (file, args, cwd, timeoutMs) => runLoggedCommand({
  file, args, cwd, timeoutMs, tailLines: 0, printTail: false,
});

async function execute(
  args: string[], cwd: string, timeoutMs: number, runtime: NugetRestoreRuntime,
  commands: NugetRestoreResult["commands"], operation: "sdk-version" | "restore",
): Promise<CommandExecution> {
  let result: CommandRunResult;
  try { result = await (runtime.run ?? runCommand)("dotnet", args, cwd, timeoutMs); }
  catch { return { failure: "tool-error" }; }
  commands.push(commandRecord(operation, args, result));
  if (result.timedOut || result.launchErrorCode) return { result, failure: "tool-error" };
  try { return { result, output: await outputText(result) }; }
  catch { return { result, failure: "invalid-output" }; }
}

export async function runNugetRestore(options: NugetRestoreOptions, runtime: NugetRestoreRuntime = {}): Promise<NugetRestoreResult> {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required for NuGet restore");
  if (!options.targetPath?.trim()) throw new Error("A .NET project or solution target is required");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error(`NuGet restore timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);

  const target = await resolveDotnetTarget(options.repositoryPath, options.targetPath);
  const config = await resolveNugetConfig(target.repositoryRoot, options.nugetConfigPath, options.requireTrustedSigners ?? false);
  const sourceFingerprint = await workingTreeFingerprint(target.repositoryRoot);
  const commands: NugetRestoreResult["commands"] = [];
  let sdkVersion: string | undefined;
  let restoreExitCode: number | null = null;
  let auditStatus: NugetAuditStatus = "not-run";
  let vulnerabilityWarningCodes: string[] = [];
  let advisoryDataWarningCodes: string[] = [];
  let outcome: NugetRestoreOutcome = "tool-error";

  const sdk = await execute(["--version"], target.repositoryRoot, timeoutMs, runtime, commands, "sdk-version");
  if (sdk.failure) outcome = sdk.failure;
  else if (!sdk.result || sdk.result.exitCode !== 0) outcome = "tool-error";
  else {
    sdkVersion = sdk.output?.trim() ?? "";
    if (!supportsExplicitAuditSources(sdkVersion)) outcome = "unsupported-sdk";
    else {
      const command = createNugetRestoreCommand(target.target, config.path);
      const restore = await execute(command.args, target.repositoryRoot, timeoutMs, runtime, commands, "restore");
      if (restore.result) restoreExitCode = restore.result.exitCode;
      if (restore.failure) outcome = restore.failure;
      else if (!restore.result || restore.output === undefined) outcome = "invalid-output";
      else {
        advisoryDataWarningCodes = diagnosticCodes(restore.output, AUDIT_UNAVAILABLE_CODES);
        vulnerabilityWarningCodes = diagnosticCodes(restore.output, VULNERABILITY_CODES);
        if (advisoryDataWarningCodes.length) {
          auditStatus = "unavailable";
          outcome = "audit-unavailable";
        } else if (restoreExitCode === 0 || vulnerabilityWarningCodes.length) {
          auditStatus = "complete";
          outcome = vulnerabilityWarningCodes.length ? "vulnerabilities-found" : "clean";
        } else {
          outcome = "restore-failed";
        }
      }
    }
  }

  const sourceStable = sourceFingerprint === await workingTreeFingerprint(target.repositoryRoot);
  if (!sourceStable) outcome = "source-changed";
  const summary = summarize(outcome, vulnerabilityWarningCodes, advisoryDataWarningCodes, restoreExitCode);
  return {
    targetPath: target.targetPath,
    nugetConfigPath: config.relativePath,
    ...(sdkVersion ? { sdkVersion } : {}),
    ...config.policy,
    commands,
    restoreExitCode,
    auditStatus,
    vulnerabilityWarningCodes,
    advisoryDataWarningCodes,
    outcome,
    passed: outcome === "clean" && sourceStable,
    sourceFingerprint,
    sourceStable,
    summary,
  };
}
