import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";
import { createGradleTaskCommand } from "./technology-commands.js";

const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_METADATA_BYTES = 16 * 1024 * 1024;
const METADATA_RELATIVE_PATH = join("gradle", "verification-metadata.xml");

export type GradleVerificationErrorCode =
  | "metadata-missing"
  | "metadata-invalid"
  | "metadata-too-large"
  | "metadata-unreadable"
  | "metadata-review-mismatch"
  | "metadata-changed-during-verification"
  | "gradle-not-installed"
  | "gradle-launch-failed"
  | "gradle-timeout"
  | "dependency-verification-failed"
  | "gradle-task-failed";

export type GradleDependencyVerificationResult = {
  passed: boolean;
  task: string;
  metadataPath: string;
  metadataSha256?: string;
  error?: { code: GradleVerificationErrorCode; summary: string; exitCode?: number };
  outputFile?: string;
  lineCount?: number;
};

export type GradleDependencyVerificationOptions = {
  projectPath: string;
  task: string;
  /** SHA-256 of verification-metadata.xml after an authorized human review. */
  reviewedMetadataSha256: string;
  timeoutMs?: number;
};

export type GradleDependencyVerificationRuntime = {
  run?: (options: CommandOutputOptions) => Promise<CommandOutput>;
};

type MetadataErrorCode = "metadata-missing" | "metadata-invalid" | "metadata-too-large" | "metadata-unreadable";
type MetadataFingerprint =
  | { path: string; sha256: string }
  | { path: string; error: MetadataErrorCode };

function isWithin(root: string, candidate: string): boolean {
  const relativePath = relative(root, candidate);
  return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));
}

async function fingerprintMetadata(projectPath: string): Promise<MetadataFingerprint> {
  const unresolvedPath = join(resolve(projectPath), METADATA_RELATIVE_PATH);
  let root: string;
  try {
    root = await realpath(resolve(projectPath));
  } catch {
    return { path: unresolvedPath, error: "metadata-unreadable" };
  }
  const path = join(root, METADATA_RELATIVE_PATH);
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
  } catch (error) {
    return { path, error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "metadata-missing" : "metadata-unreadable" };
  }
  if (!info.isFile()) return { path, error: "metadata-invalid" };
  if (info.size > MAX_METADATA_BYTES) return { path, error: "metadata-too-large" };
  let canonicalPath: string;
  try {
    canonicalPath = await realpath(path);
  } catch {
    return { path, error: "metadata-unreadable" };
  }
  if (!isWithin(root, canonicalPath)) return { path, error: "metadata-invalid" };

  const hash = createHash("sha256");
  const stream = createReadStream(canonicalPath);
  let bytesRead = 0;
  try {
    for await (const chunk of stream) {
      bytesRead += chunk.length;
      if (bytesRead > MAX_METADATA_BYTES) {
        stream.destroy();
        return { path, error: "metadata-too-large" };
      }
      hash.update(chunk);
    }
  } catch {
    return { path, error: "metadata-unreadable" };
  }
  return { path: canonicalPath, sha256: hash.digest("hex") };
}

function validate(options: GradleDependencyVerificationOptions): { projectPath: string; task: string; reviewedMetadataSha256: string; timeoutMs: number } {
  if (typeof options.projectPath !== "string" || !options.projectPath.trim() || options.projectPath.includes("\0")) throw new Error("Gradle project path is required and cannot contain NUL characters");
  if (typeof options.task !== "string" || !/^[A-Za-z0-9_.:-]+$/u.test(options.task)) {
    throw new Error("Gradle task must be a name without command-line flags");
  }
  if (typeof options.reviewedMetadataSha256 !== "string" || !/^[a-f0-9]{64}$/iu.test(options.reviewedMetadataSha256)) {
    throw new Error("A reviewed verification metadata SHA-256 digest is required");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Gradle dependency verification timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  }
  return {
    projectPath: resolve(options.projectPath),
    task: options.task,
    reviewedMetadataSha256: options.reviewedMetadataSha256.toLowerCase(),
    timeoutMs,
  };
}

function metadataFailure(task: string, metadataPath: string, code: MetadataErrorCode | "metadata-review-mismatch" | "metadata-changed-during-verification", metadataSha256?: string): GradleDependencyVerificationResult {
  const summaries: Record<typeof code, string> = {
    "metadata-missing": "Gradle verification metadata is missing",
    "metadata-invalid": "Gradle verification metadata must be a regular file inside the project",
    "metadata-too-large": `Gradle verification metadata exceeds the ${MAX_METADATA_BYTES}-byte safety limit`,
    "metadata-unreadable": "Gradle verification metadata could not be read",
    "metadata-review-mismatch": "Gradle verification metadata differs from the reviewed SHA-256 digest",
    "metadata-changed-during-verification": "Gradle verification metadata changed while the task was running",
  };
  return { passed: false, task, metadataPath, ...(metadataSha256 ? { metadataSha256 } : {}), error: { code, summary: summaries[code] } };
}

function windowsCommand(file: string, args: string[]): { file: string; args: string[] } {
  if (process.platform !== "win32" || !/\.bat$/iu.test(file)) return { file, args };
  return {
    file: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${file} ${args.join(" ")}"`],
  };
}

function commandFailureCode(result: CommandOutput): GradleVerificationErrorCode {
  if (result.timedOut) return "gradle-timeout";
  if (result.launchErrorCode === "ENOENT") return "gradle-not-installed";
  if (result.launchErrorCode) return "gradle-launch-failed";
  const output = [...(result.tail ?? []), result.stdout ?? "", result.stderr ?? ""];
  if (output.some((line) => /could not parse.*verification metadata|verification.metadata.*(?:invalid|parse|malformed)/iu.test(line))) {
    return "metadata-invalid";
  }
  if (output.some((line) => /dependency verification failed|signature verification failed|checksum verification failed|failed to verify artifact/iu.test(line))) {
    return "dependency-verification-failed";
  }
  return "gradle-task-failed";
}

function commandFailureSummary(code: GradleVerificationErrorCode): string {
  switch (code) {
    case "metadata-invalid": return "Gradle rejected its verification metadata file";
    case "gradle-not-installed": return "Gradle could not be launched because the wrapper or executable is missing";
    case "gradle-launch-failed": return "Gradle could not be launched";
    case "gradle-timeout": return "Gradle dependency verification timed out";
    case "dependency-verification-failed": return "Gradle rejected a dependency checksum or signature";
    default: return "Gradle task failed while dependency verification was enabled";
  }
}

/** Runs one explicit Gradle task in strict dependency verification mode against caller-reviewed metadata. */
export async function runGradleDependencyVerification(
  options: GradleDependencyVerificationOptions,
  runtime: GradleDependencyVerificationRuntime = {},
): Promise<GradleDependencyVerificationResult> {
  const validated = validate(options);
  const metadata = await fingerprintMetadata(validated.projectPath);
  if ("error" in metadata) return metadataFailure(validated.task, metadata.path, metadata.error);
  if (metadata.sha256 !== validated.reviewedMetadataSha256) {
    return metadataFailure(validated.task, metadata.path, "metadata-review-mismatch", metadata.sha256);
  }

  const gradle = await createGradleTaskCommand(validated.task, validated.projectPath);
  const invocation = windowsCommand(gradle.file, ["--dependency-verification=strict", ...gradle.args]);
  const result = await (runtime.run ?? runLoggedCommand)({
    ...invocation,
    cwd: validated.projectPath,
    timeoutMs: validated.timeoutMs,
    tailLines: 30,
    printTail: false,
  });
  const currentMetadata = await fingerprintMetadata(validated.projectPath);
  if ("error" in currentMetadata) return metadataFailure(validated.task, metadata.path, currentMetadata.error, metadata.sha256);
  if (currentMetadata.sha256 !== metadata.sha256) {
    return metadataFailure(validated.task, metadata.path, "metadata-changed-during-verification", metadata.sha256);
  }
  if (result.timedOut || result.launchErrorCode || result.exitCode !== 0) {
    const code = commandFailureCode(result);
    return {
      passed: false,
      task: validated.task,
      metadataPath: metadata.path,
      metadataSha256: metadata.sha256,
      error: { code, summary: commandFailureSummary(code), exitCode: result.exitCode },
      ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
    };
  }
  return {
    passed: true,
    task: validated.task,
    metadataPath: metadata.path,
    metadataSha256: metadata.sha256,
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}
