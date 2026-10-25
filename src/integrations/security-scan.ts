import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT = 4 * 1024 * 1024;

export type SecurityScanPolicy = "blocking" | "advisory";
export type SecurityScanOptions = { repositoryPath: string; policy: SecurityScanPolicy; timeoutMs?: number };
export type SecurityScanResult = { tool: "osv-scanner"; policy: SecurityScanPolicy; passed: boolean; vulnerabilityCount: number; affectedPackageCount: number; summary: string };
export type SecurityScannerRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };

type SecurityConfig = { securityScan?: { provider?: unknown; policy?: unknown } };

async function configuredPolicy(repositoryPath: string): Promise<SecurityScanPolicy | undefined> {
  let value: unknown;
  try { value = JSON.parse(await readFile(join(resolve(repositoryPath), ".software-factory.json"), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Could not read .software-factory.json security scan configuration");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(".software-factory.json must contain an object");
  const config = value as SecurityConfig;
  if (config.securityScan === undefined) return undefined;
  if (!config.securityScan || typeof config.securityScan !== "object" || Array.isArray(config.securityScan)) {
    throw new Error("securityScan configuration must be an object");
  }
  if (config.securityScan.provider !== "osv-scanner") throw new Error("securityScan.provider must be 'osv-scanner'");
  if (config.securityScan.policy !== "blocking" && config.securityScan.policy !== "advisory") {
    throw new Error("securityScan.policy must be 'blocking' or 'advisory'");
  }
  return config.securityScan.policy;
}

async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("OSV-Scanner timed out");
    if (details.code === "ENOENT") throw new Error("osv-scanner is not installed");
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}

function countVulnerabilities(output: string): { vulnerabilityCount: number; affectedPackageCount: number } {
  let value: unknown;
  try { value = JSON.parse(output); } catch { throw new Error("OSV-Scanner returned invalid JSON"); }
  if (!value || typeof value !== "object" || !Array.isArray((value as { results?: unknown }).results)) {
    throw new Error("OSV-Scanner returned an unsupported JSON result");
  }
  const ids = new Set<string>();
  let affectedPackageCount = 0;
  for (const result of (value as { results: unknown[] }).results) {
    if (!result || typeof result !== "object" || !Array.isArray((result as { packages?: unknown }).packages)) {
      throw new Error("OSV-Scanner returned an unsupported package result");
    }
    for (const item of (result as { packages: unknown[] }).packages) {
      if (!item || typeof item !== "object") throw new Error("OSV-Scanner returned an unsupported package result");
      const pack = item as { vulnerabilities?: unknown; groups?: unknown };
      const vulnerabilities = pack.vulnerabilities ?? [];
      const groups = pack.groups;
      if (!Array.isArray(vulnerabilities) || (groups !== undefined && !Array.isArray(groups))) {
        throw new Error("OSV-Scanner returned an unsupported vulnerability result");
      }
      const packageIds = new Set<string>();
      if (Array.isArray(groups)) {
        for (const group of groups) {
          if (!group || typeof group !== "object" || !Array.isArray((group as { ids?: unknown }).ids) ||
              !(group as { ids: unknown[] }).ids.every((id) => typeof id === "string")) {
            throw new Error("OSV-Scanner returned an unsupported vulnerability group");
          }
          const ids = (group as { ids: string[] }).ids;
          const id = ids[0];
          if (id) packageIds.add(id);
        }
      } else {
        for (const vulnerability of vulnerabilities) {
          if (!vulnerability || typeof vulnerability !== "object" || typeof (vulnerability as { id?: unknown }).id !== "string") {
            throw new Error("OSV-Scanner returned an unsupported vulnerability");
          }
          packageIds.add((vulnerability as { id: string }).id);
        }
      }
      if (packageIds.size) affectedPackageCount++;
      for (const id of packageIds) ids.add(id);
    }
  }
  return { vulnerabilityCount: ids.size, affectedPackageCount };
}

export async function runSecurityScan(options: SecurityScanOptions, runtime: SecurityScannerRuntime = {}): Promise<SecurityScanResult> {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
  if (options.policy !== "blocking" && options.policy !== "advisory") throw new Error("Security scan policy must be 'blocking' or 'advisory'");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Security scan timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  let result: { exitCode: number; stdout?: string; stderr?: string };
  try { result = await (runtime.run ?? run)("osv-scanner", ["scan", "source", "-r", ".", "--format=json"], resolve(options.repositoryPath), timeoutMs); }
  catch (error) {
    const details = error as NodeJS.ErrnoException & { killed?: boolean };
    if (details.killed) throw new Error("OSV-Scanner timed out");
    if (details.code === "ENOENT") throw new Error("osv-scanner is not installed");
    throw error;
  }
  if (result.exitCode === 128) throw new Error("OSV-Scanner found no supported dependency manifests or lockfiles");
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(`OSV-Scanner failed (exit ${result.exitCode})`);
  const counts = countVulnerabilities(result.stdout ?? "");
  if ((result.exitCode === 0) !== (counts.vulnerabilityCount === 0)) {
    throw new Error("OSV-Scanner exit status did not match its JSON results");
  }
  const passed = options.policy === "advisory" || counts.vulnerabilityCount === 0;
  const summary = counts.vulnerabilityCount
    ? `osv-scanner found ${counts.vulnerabilityCount} vulnerability group(s) affecting ${counts.affectedPackageCount} package(s)`
    : "osv-scanner found no known vulnerabilities";
  return { tool: "osv-scanner", policy: options.policy, passed, ...counts, summary };
}

export async function runConfiguredSecurityScan(repositoryPath: string, runtime: SecurityScannerRuntime = {}): Promise<SecurityScanResult | undefined> {
  const policy = await configuredPolicy(repositoryPath);
  return policy ? runSecurityScan({ repositoryPath, policy }, runtime) : undefined;
}
