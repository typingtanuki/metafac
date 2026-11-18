export type WorkerOperatingSystem = "linux" | "macos" | "windows";
export type WorkerArchitecture = "x64" | "arm64";
export type WorkerPlatform = Readonly<{ os: WorkerOperatingSystem; architecture: WorkerArchitecture }>;
export type PlatformWorker = Readonly<{ id: string; platform: WorkerPlatform }>;
export type PlatformWorkerRequest = Readonly<{ executable: string; args: readonly string[]; workingDirectory: string; timeoutMs: number }>;
export type PlatformWorkerPool = Readonly<{
  select(target: WorkerPlatform): Promise<PlatformWorker | undefined>;
  execute(workerId: string, request: PlatformWorkerRequest): Promise<Readonly<{ exitCode: number; outputReference?: string }>>;
}>;
export type PlatformWorkerResult = Readonly<{ status: "unavailable" | "failed" | "succeeded"; target: WorkerPlatform; workerId?: string; exitCode?: number; outputReference?: string; reason?: string }>;

function samePlatform(left: WorkerPlatform, right: WorkerPlatform): boolean {
  return left.os === right.os && left.architecture === right.architecture;
}

/** Selects and verifies an exact OS/architecture match before issuing any command to a remote worker. */
export async function executeOnPlatformWorker(pool: PlatformWorkerPool, target: WorkerPlatform, request: PlatformWorkerRequest): Promise<PlatformWorkerResult> {
  const worker = await pool.select(target);
  if (!worker) return Object.freeze({ status: "unavailable", target, reason: `No ${target.os}/${target.architecture} worker is available.` });
  if (!worker.id.trim() || !samePlatform(worker.platform, target)) return Object.freeze({ status: "failed", target, workerId: worker.id, reason: "Selected worker platform did not match the requested target; command was not dispatched." });
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 300_000) throw new Error("Platform worker timeout must be between 1 and 300000 milliseconds");
  const result = await pool.execute(worker.id, request);
  if (!Number.isInteger(result.exitCode)) throw new Error("Platform worker returned an invalid exit code");
  return Object.freeze({ status: result.exitCode === 0 ? "succeeded" : "failed", target, workerId: worker.id, exitCode: result.exitCode, ...(result.outputReference ? { outputReference: result.outputReference } : {}) });
}
