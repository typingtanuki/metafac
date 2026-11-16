import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";
import {
  ANDROID_MUTATION_POLICY_TIMEOUT_MS,
  authorizeAndroidDeviceMutations,
  selectConnectedAndroidSerials,
  type AndroidDeviceMutation,
  type AndroidDeviceMutationAuthorizer,
  type AndroidDeviceRuntime,
} from "./android-adb.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";

export const DEFAULT_BUNDLETOOL_TIMEOUT_MS = 300_000;
export const MAX_BUNDLETOOL_TIMEOUT_MS = 300_000;

export type AndroidApkSetSigning =
  | { mode: "debug" }
  | { mode: "keystore"; keystorePath: string; keyAlias: string; keystorePasswordFile: string; keyPasswordFile?: string };
export type AndroidApkSetSigningRequest = {
  operation: "build-and-sign-apk-set";
  bundlePath: string;
  bundleSha256: string;
  deviceSpecPath: string;
  deviceSpecSha256: string;
  outputPath: string;
  signing: AndroidApkSetSigning;
};
export type AndroidApkSetSigningAuthorizer = (request: AndroidApkSetSigningRequest) => Promise<"allow" | "deny">;
export type AndroidApkSetBuildOptions = {
  repositoryPath: string;
  bundlePath: string;
  deviceSpecPath: string;
  outputPath: string;
  signing: AndroidApkSetSigning;
  timeoutMs?: number;
};
export type AndroidApkSetBuildResult = {
  bundlePath: string;
  bundleSha256: string;
  deviceSpecPath: string;
  deviceSpecSha256: string;
  apkSetPath: string;
  apkSetSha256: string;
  signingMode: AndroidApkSetSigning["mode"];
  outputFile?: string;
  lineCount?: number;
};
export type AndroidApkSetInstallOptions = { repositoryPath: string; apkSetPath: string; serial: string; timeoutMs?: number };
export type AndroidApkSetInstallResult = { serial: string; apkSetPath: string; apkSetSha256: string; outputFile?: string; lineCount?: number };
export type AndroidApkSetRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };

type Fingerprint = { path: string; sha256: string };

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function requirePath(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`${label} is required and cannot contain NUL characters`);
  return value;
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_BUNDLETOOL_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1_000 || timeout > MAX_BUNDLETOOL_TIMEOUT_MS) {
    throw new Error(`Bundletool timeout must be between 1000 and ${MAX_BUNDLETOOL_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

async function fingerprintInsideRepository(root: string, path: string, label: string, extension: RegExp): Promise<Fingerprint> {
  const candidate = resolve(root, path);
  if (!extension.test(candidate)) throw new Error(`${label} must use the expected ${extension.source.replaceAll("\\.", ".")} extension`);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(candidate);
  } catch {
    throw new Error(`${label} is missing or unreadable: ${candidate}`);
  }
  if (!info.isFile()) throw new Error(`${label} must be a regular file inside the repository`);
  const canonicalPath = await realpath(candidate);
  if (!isWithin(root, canonicalPath)) throw new Error(`${label} must resolve inside the repository`);
  const hash = createHash("sha256");
  const stream = createReadStream(canonicalPath);
  try {
    for await (const chunk of stream) hash.update(chunk);
  } catch {
    throw new Error(`${label} could not be read: ${canonicalPath}`);
  }
  return { path: canonicalPath, sha256: hash.digest("hex") };
}

async function outputPathInsideRepository(root: string, path: string): Promise<string> {
  const candidate = resolve(root, requirePath(path, "APK set output path"));
  if (!/\.apks$/iu.test(candidate)) throw new Error("APK set output path must end with .apks");
  const parent = await realpath(dirname(candidate));
  if (!isWithin(root, parent)) throw new Error("APK set output directory must resolve inside the repository");
  const output = join(parent, basename(candidate));
  try {
    await lstat(output);
    throw new Error(`APK set output already exists: ${output}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return output;
}

async function resolveSigningFile(root: string, path: string, label: string): Promise<string> {
  const candidate = resolve(root, requirePath(path, label));
  const info = await lstat(candidate).catch(() => undefined);
  if (!info?.isFile()) throw new Error(`${label} must be an existing regular file`);
  return realpath(candidate);
}

async function authorizeSigning(request: AndroidApkSetSigningRequest, authorize: AndroidApkSetSigningAuthorizer): Promise<void> {
  if (typeof authorize !== "function") throw new Error("A host-owned APK-set signing authorizer is required");
  let timer: NodeJS.Timeout | undefined;
  try {
    const decision = await Promise.race([
      Promise.resolve().then(() => authorize(Object.freeze({ ...request, signing: Object.freeze({ ...request.signing }) }))),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("APK-set signing authorization timed out")), ANDROID_MUTATION_POLICY_TIMEOUT_MS);
      }),
    ]);
    if (decision !== "allow") throw new Error("APK-set signing was not authorized");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function signingArguments(signing: AndroidApkSetSigning, root: string): Promise<{ signing: AndroidApkSetSigning; args: string[] }> {
  if (!signing || typeof signing !== "object") throw new Error("An explicit APK-set signing mode is required");
  const allowedKeys = signing.mode === "debug"
    ? new Set(["mode"])
    : new Set(["mode", "keystorePath", "keyAlias", "keystorePasswordFile", "keyPasswordFile"]);
  if (Object.keys(signing).some((key) => !allowedKeys.has(key))) throw new Error("Unknown APK-set signing option");
  if (signing.mode === "debug") return { signing: { mode: "debug" }, args: [] };
  if (signing.mode !== "keystore") throw new Error("APK-set signing mode must be debug or keystore");
  if (typeof signing.keyAlias !== "string" || !signing.keyAlias.trim() || /[\r\n\0]/u.test(signing.keyAlias)) {
    throw new Error("APK signing key alias is required and cannot contain line breaks");
  }
  if (signing.keyPasswordFile !== undefined && (typeof signing.keyPasswordFile !== "string" || !signing.keyPasswordFile.trim())) {
    throw new Error("APK key password file must be a non-empty path when specified");
  }
  const [keystore, keystorePassword, keyPassword] = await Promise.all([
    resolveSigningFile(root, signing.keystorePath, "APK signing keystore"),
    resolveSigningFile(root, signing.keystorePasswordFile, "APK keystore password file"),
    signing.keyPasswordFile ? resolveSigningFile(root, signing.keyPasswordFile, "APK key password file") : Promise.resolve(undefined),
  ]);
  const normalized: AndroidApkSetSigning = {
    mode: "keystore",
    keystorePath: keystore,
    keyAlias: signing.keyAlias,
    keystorePasswordFile: keystorePassword,
    ...(keyPassword ? { keyPasswordFile: keyPassword } : {}),
  };
  return {
    signing: normalized,
    args: [
      `--ks=${keystore}`,
      `--ks-key-alias=${signing.keyAlias}`,
      `--ks-pass=file:${keystorePassword}`,
      ...(keyPassword ? [`--key-pass=file:${keyPassword}`] : []),
    ],
  };
}

function commandFailure(result: CommandOutput, label: string, timeoutMs: number): string | undefined {
  if (result.timedOut) return `${label} timed out after ${timeoutMs} ms${fullOutputReference(result)}`;
  if (result.launchErrorCode === "ENOENT") return `bundletool is not installed${fullOutputReference(result)}`;
  if (result.launchErrorCode) return `${label} could not be launched (${result.launchErrorCode})${fullOutputReference(result)}`;
  if (result.exitCode !== 0) return `${label} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`;
  return undefined;
}

async function runBundletool(runtime: AndroidApkSetRuntime, args: string[], root: string, timeoutMs: number): Promise<CommandOutput> {
  return (runtime.run ?? runLoggedCommand)({ file: "bundletool", args, cwd: root, timeoutMs, tailLines: 30, printTail: false });
}

/** Builds and signs a device-specific APK set only after explicit host authorization. */
export async function buildAndroidApkSet(
  options: AndroidApkSetBuildOptions,
  authorize: AndroidApkSetSigningAuthorizer,
  runtime: AndroidApkSetRuntime = {},
): Promise<AndroidApkSetBuildResult> {
  const repositoryPath = requirePath(options.repositoryPath, "Repository path");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const root = await realpath(resolve(repositoryPath));
  const [bundle, deviceSpec] = await Promise.all([
    fingerprintInsideRepository(root, requirePath(options.bundlePath, "Android App Bundle path"), "Android App Bundle", /\.aab$/iu),
    fingerprintInsideRepository(root, requirePath(options.deviceSpecPath, "Android device specification path"), "Android device specification", /\.json$/iu),
  ]);
  const output = await outputPathInsideRepository(root, options.outputPath);
  const resolvedSigning = await signingArguments(options.signing, root);
  const request: AndroidApkSetSigningRequest = {
    operation: "build-and-sign-apk-set",
    bundlePath: bundle.path,
    bundleSha256: bundle.sha256,
    deviceSpecPath: deviceSpec.path,
    deviceSpecSha256: deviceSpec.sha256,
    outputPath: output,
    signing: Object.freeze({ ...resolvedSigning.signing }),
  };
  await authorizeSigning(request, authorize);
  const [bundleAuthorized, specAuthorized] = await Promise.all([
    fingerprintInsideRepository(root, bundle.path, "Android App Bundle", /\.aab$/iu),
    fingerprintInsideRepository(root, deviceSpec.path, "Android device specification", /\.json$/iu),
  ]);
  if (bundleAuthorized.sha256 !== bundle.sha256 || specAuthorized.sha256 !== deviceSpec.sha256) {
    throw new Error("Android App Bundle or device specification changed after signing authorization");
  }
  const args = [
    "build-apks",
    `--bundle=${bundle.path}`,
    `--output=${output}`,
    `--device-spec=${deviceSpec.path}`,
    ...resolvedSigning.args,
  ];
  const command = await runBundletool(runtime, args, root, timeoutMs);
  const failure = commandFailure(command, "bundletool build-apks", timeoutMs);
  if (failure) throw new Error(failure);
  const [bundleAfter, specAfter] = await Promise.all([
    fingerprintInsideRepository(root, bundle.path, "Android App Bundle", /\.aab$/iu),
    fingerprintInsideRepository(root, deviceSpec.path, "Android device specification", /\.json$/iu),
  ]);
  if (bundleAfter.sha256 !== bundle.sha256 || specAfter.sha256 !== deviceSpec.sha256) {
    throw new Error("Android App Bundle or device specification changed during APK-set generation; signing evidence was discarded");
  }
  const apkSet = await fingerprintInsideRepository(root, output, "APK set", /\.apks$/iu);
  return {
    bundlePath: bundle.path,
    bundleSha256: bundle.sha256,
    deviceSpecPath: deviceSpec.path,
    deviceSpecSha256: deviceSpec.sha256,
    apkSetPath: apkSet.path,
    apkSetSha256: apkSet.sha256,
    signingMode: resolvedSigning.signing.mode,
    ...(command.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {}),
  };
}

/** Installs one reviewed APK set on one explicit connected device after host authorization. */
export async function installAndroidApkSet(
  options: AndroidApkSetInstallOptions,
  authorize: AndroidDeviceMutationAuthorizer,
  runtime: AndroidApkSetRuntime = {},
  deviceRuntime: AndroidDeviceRuntime = {},
): Promise<AndroidApkSetInstallResult> {
  const repositoryPath = requirePath(options.repositoryPath, "Repository path");
  const serial = requirePath(options.serial, "Android device serial");
  const timeoutMs = validateTimeout(options.timeoutMs);
  const root = await realpath(resolve(repositoryPath));
  const apkSet = await fingerprintInsideRepository(root, requirePath(options.apkSetPath, "APK set path"), "APK set", /\.apks$/iu);
  const selected = await selectConnectedAndroidSerials(root, [serial], deviceRuntime);
  const mutation: AndroidDeviceMutation = { operation: "install-apks", serial: selected[0]!, apksPath: apkSet.path, apksSha256: apkSet.sha256 };
  await authorizeAndroidDeviceMutations([mutation], authorize);
  const beforeInstall = await fingerprintInsideRepository(root, apkSet.path, "APK set", /\.apks$/iu);
  if (beforeInstall.sha256 !== apkSet.sha256) throw new Error("APK set changed after installation authorization");
  const command = await runBundletool(runtime, ["install-apks", `--apks=${apkSet.path}`, `--device-id=${serial}`], root, timeoutMs);
  const failure = commandFailure(command, `bundletool install-apks on ${serial}`, timeoutMs);
  if (failure) throw new Error(failure);
  const afterInstall = await fingerprintInsideRepository(root, apkSet.path, "APK set", /\.apks$/iu);
  if (afterInstall.sha256 !== apkSet.sha256) throw new Error("APK set changed during device installation");
  return {
    serial,
    apkSetPath: apkSet.path,
    apkSetSha256: apkSet.sha256,
    ...(command.outputFile ? { outputFile: command.outputFile, lineCount: command.lineCount ?? 0 } : {}),
  };
}
