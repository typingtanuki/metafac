import type { Dirent } from "node:fs";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { join, relative, sep } from "node:path";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 5_000;
const COMMAND_OUTPUT_LIMIT = 64 * 1024;
const MAX_BUILD_FILES = 256;
const MAX_BUILD_FILE_BYTES = 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set([".git", ".gradle", ".idea", "build", "node_modules", "out", "target"]);

type HostCommandOptions = { cwd: string; timeout: number; maxBuffer: number; windowsHide: true };
export type GradleEnvironmentRunner = (file: string, args: string[], options: HostCommandOptions) => Promise<{ stdout: string; stderr?: string }>;

export type HostToolVersion = {
  status: "available" | "not-installed" | "unavailable";
  version?: string;
};

export type GradleEnvironmentReport = {
  projectPath: string;
  wrapper: {
    distributionUrlStatus: "configured" | "missing" | "invalid";
    propertiesPresent: boolean;
    distributionUrl?: string;
    distributionVersion?: string;
    distributionSha256Sum?: string;
    distributionChecksumStatus: "configured" | "missing" | "invalid";
    wrapperJarPresent: boolean;
    wrapperJarSha256?: string;
    scripts: { unix: boolean; windows: boolean };
    trust: "unverified";
  };
  host: { gradle: HostToolVersion; java: HostToolVersion };
  toolchains: {
    declarations: { file: string; line: number; javaVersion: number }[];
    requestedJavaVersions: number[];
    versionsNotReportedByPathJava: number[];
    scanComplete: boolean;
    autoDownloadSetting: "enabled" | "disabled" | "unspecified";
    resolverPluginSeen: boolean;
    provisioningAssessment: "not-indicated" | "resolver-visible" | "uncertain";
  };
};

const runHostCommand: GradleEnvironmentRunner = (file, args, options) => execFileAsync(file, args, options);

function parseProperties(contents: string): Map<string, string> {
  const values = new Map<string, string>();
  const logicalLines: string[] = [];
  let pending = "";
  for (const line of contents.split(/\r?\n/u)) {
    const continued = pending.length > 0;
    const joined = `${pending}${continued ? line.trimStart() : line}`;
    let trailingSlashes = 0;
    for (let index = joined.length - 1; index >= 0 && joined[index] === "\\"; index--) trailingSlashes++;
    if (trailingSlashes % 2 === 1) {
      pending = joined.slice(0, -1);
      continue;
    }
    logicalLines.push(joined);
    pending = "";
  }
  if (pending) logicalLines.push(pending);
  for (const line of logicalLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const separator = trimmed.search(/(?<!\\)[=:\s]/u);
    const key = (separator < 0 ? trimmed : trimmed.slice(0, separator)).trim().replace(/\\(.)/gu, "$1");
    const rawValue = separator < 0 ? "" : trimmed.slice(separator).replace(/^[=:\s]+/u, "");
    const value = rawValue.replace(/\\(.)/gu, (_match, escaped: string) => ({ t: "\t", n: "\n", r: "\r", f: "\f" }[escaped] ?? escaped));
    values.set(key, value);
  }
  return values;
}

function sanitizedDistributionUrl(value: string | undefined): { status: "configured" | "missing" | "invalid"; url?: string; version?: string } {
  if (!value) return { status: "missing" };
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { status: "invalid" };
    const url = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    const version = parsed.pathname.match(/(?:^|\/)gradle-(\d+(?:\.\d+){1,2})-(?:bin|all)\.zip$/iu)?.[1];
    return { status: "configured", url, ...(version ? { version } : {}) };
  } catch {
    return { status: "invalid" };
  }
}

async function regularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function wrapperJarFingerprint(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 32 * 1024 * 1024) return undefined;
    return createHash("sha256").update(await readFile(path)).digest("hex");
  } catch {
    return undefined;
  }
}

function javaMajorVersion(text: string): number | undefined {
  const match = text.match(/(?:openjdk|java)\s+(?:version\s+)?["']?(\d+(?:\.\d+)?)/iu)
    ?? text.match(/version\s+["'](\d+(?:\.\d+)?)/iu);
  if (!match?.[1]) return undefined;
  const parts = match[1].split(".").map(Number);
  const major = parts[0] === 1 ? parts[1] : parts[0];
  return Number.isSafeInteger(major) && major! > 0 ? major : undefined;
}

function gradleVersion(text: string): string | undefined {
  return text.match(/\bGradle\s+(\d+(?:\.\d+){1,3}(?:[-+][A-Za-z0-9.-]+)?)/u)?.[1];
}

async function inspectHostTool(
  program: string,
  args: string[],
  cwd: string,
  runner: GradleEnvironmentRunner,
  parseVersion: (text: string) => string | number | undefined,
): Promise<HostToolVersion> {
  try {
    const result = await runner(program, args, { cwd, timeout: COMMAND_TIMEOUT_MS, maxBuffer: COMMAND_OUTPUT_LIMIT, windowsHide: true });
    const version = parseVersion(`${result.stdout}\n${result.stderr ?? ""}`);
    return version === undefined ? { status: "unavailable" } : { status: "available", version: String(version) };
  } catch (error) {
    const code = error && typeof error === "object" ? (error as NodeJS.ErrnoException).code : undefined;
    return { status: code === "ENOENT" ? "not-installed" : "unavailable" };
  }
}

function parseJavaToolchains(contents: string, file: string): { file: string; line: number; javaVersion: number }[] {
  const declarations: { file: string; line: number; javaVersion: number }[] = [];
  const declarationPatterns = [
    /(?:JavaLanguageVersion\.of|jvmToolchain)\s*\(\s*["']?(\d{1,2})/gu,
    /JavaVersion\.VERSION_(1_)?(\d{1,2})\b/gu,
  ];
  contents.split(/\r?\n/u).forEach((line, index) => {
    for (const pattern of declarationPatterns) {
      pattern.lastIndex = 0;
      for (const match of line.matchAll(pattern)) {
        const major = pattern === declarationPatterns[1] && match[1] ? Number(match[2]) : Number(match[1]);
        if (Number.isSafeInteger(major) && major > 0) declarations.push({ file, line: index + 1, javaVersion: major });
      }
    }
  });
  return declarations;
}

async function collectBuildFiles(root: string): Promise<{ files: string[]; complete: boolean }> {
  const files: string[] = [];
  let complete = true;
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 8 || files.length >= MAX_BUILD_FILES) {
      complete = false;
      return;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      complete = false;
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name)) await visit(path, depth + 1);
      else if (entry.isFile() && /^(?:build|settings)\.gradle(?:\.kts)?$|^gradle\.properties$/u.test(entry.name)) {
        if (files.length >= MAX_BUILD_FILES) {
          complete = false;
          return;
        }
        files.push(path);
      }
    }
  };
  await visit(root, 0);
  return { files, complete };
}

function autoDownloadSetting(properties: Map<string, string>): "enabled" | "disabled" | "unspecified" {
  const value = properties.get("org.gradle.java.installations.auto-download")?.trim().toLowerCase();
  if (value === "false") return "disabled";
  if (value === "true") return "enabled";
  return "unspecified";
}

export async function inspectGradleEnvironment(
  projectPath: string,
  options: { run?: GradleEnvironmentRunner; platform?: NodeJS.Platform } = {},
): Promise<GradleEnvironmentReport> {
  if (typeof projectPath !== "string" || !projectPath.trim()) throw new Error("Gradle project path is required");
  const root = await realpath(projectPath);
  const platform = options.platform ?? process.platform;
  const runner = options.run ?? runHostCommand;
  const wrapperDirectory = join(root, "gradle", "wrapper");
  const propertiesPath = join(wrapperDirectory, "gradle-wrapper.properties");
  const propertiesPresent = await regularFile(propertiesPath);
  const wrapperProperties = propertiesPresent ? parseProperties(await readFile(propertiesPath, "utf8")) : new Map<string, string>();
  const distributionUrl = sanitizedDistributionUrl(wrapperProperties.get("distributionUrl"));
  const checksum = wrapperProperties.get("distributionSha256Sum")?.trim();
  const wrapperJarPath = join(wrapperDirectory, "gradle-wrapper.jar");
  const [wrapperJarSha256, wrapperJarPresent, unixScript, windowsScript, java] = await Promise.all([
    wrapperJarFingerprint(wrapperJarPath),
    regularFile(wrapperJarPath),
    regularFile(join(root, "gradlew")),
    regularFile(join(root, "gradlew.bat")),
    inspectHostTool("java", ["--version"], root, runner, (text) => javaMajorVersion(text)),
  ]);
  const gradleProgram = platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "gradle";
  const gradleArgs = platform === "win32" ? ["/d", "/s", "/c", "gradle --version"] : ["--version"];
  const gradle = await inspectHostTool(gradleProgram, gradleArgs, root, runner, gradleVersion);
  const scan = await collectBuildFiles(root);
  const declarations: GradleEnvironmentReport["toolchains"]["declarations"] = [];
  const rootProperties = new Map<string, string>();
  let resolverPluginSeen = false;
  for (const path of scan.files) {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size > MAX_BUILD_FILE_BYTES) {
        scan.complete = false;
        continue;
      }
      const text = await readFile(path, "utf8");
      const relativePath = relative(root, path).split(sep).join("/");
      if (relativePath === "gradle.properties") for (const [key, value] of parseProperties(text)) rootProperties.set(key, value);
      if (relativePath.endsWith(".gradle") || relativePath.endsWith(".gradle.kts")) declarations.push(...parseJavaToolchains(text, relativePath));
      if (/foojay-resolver(?:-convention)?|resolverClass\s*=/u.test(text)) resolverPluginSeen = true;
    } catch {
      scan.complete = false;
    }
  }
  const requestedJavaVersions = [...new Set(declarations.map(({ javaVersion }) => javaVersion))].sort((left, right) => left - right);
  const pathJavaVersion = java.status === "available" ? Number(java.version) : undefined;
  const versionsNotReportedByPathJava = pathJavaVersion === undefined
    ? requestedJavaVersions
    : requestedJavaVersions.filter((version) => version !== pathJavaVersion);
  const autoDownload = autoDownloadSetting(rootProperties);
  const provisioningAssessment = versionsNotReportedByPathJava.length === 0
    ? "not-indicated"
    : resolverPluginSeen && autoDownload !== "disabled" ? "resolver-visible" : "uncertain";

  return {
    projectPath: root,
    wrapper: {
      distributionUrlStatus: distributionUrl.status,
      propertiesPresent,
      ...(distributionUrl.url ? { distributionUrl: distributionUrl.url } : {}),
      ...(distributionUrl.version ? { distributionVersion: distributionUrl.version } : {}),
      ...(checksum ? { distributionSha256Sum: checksum } : {}),
      distributionChecksumStatus: !checksum ? "missing" : /^[a-f0-9]{64}$/iu.test(checksum) ? "configured" : "invalid",
      wrapperJarPresent,
      ...(wrapperJarSha256 ? { wrapperJarSha256 } : {}),
      scripts: { unix: unixScript, windows: windowsScript },
      trust: "unverified",
    },
    host: { gradle, java },
    toolchains: {
      declarations,
      requestedJavaVersions,
      versionsNotReportedByPathJava,
      scanComplete: scan.complete,
      autoDownloadSetting: autoDownload,
      resolverPluginSeen,
      provisioningAssessment,
    },
  };
}
