import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export type CiProvider = "github-actions" | "gitlab";
export type CiStatusOptions = Readonly<{ repositoryPath: string; provider: CiProvider; repositoryId: string; commitSha: string; timeoutMs?: number }>;
export type CiCheck = Readonly<{ name: string; state: "success" | "failure" | "pending" }>;
export type CiStatusResult = Readonly<{ provider: CiProvider; commitSha: string; state: "success" | "failure" | "pending"; completeness: "complete" | "incomplete"; checks: readonly CiCheck[]; reason?: string }>;
export type CiStatusRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string> };

async function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  const { stdout } = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true });
  return stdout.trim();
}
function validate(options: CiStatusOptions): { timeout: number; sha: string } {
  if (!options.repositoryPath?.trim()) throw new Error("CI status repositoryPath is required");
  if (!options.repositoryId?.trim() || options.repositoryId.startsWith("-") || options.repositoryId.includes("\0")) throw new Error("CI status repositoryId is required");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(options.commitSha)) throw new Error("CI status requires an exact full commit SHA");
  const timeout = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > 300_000) throw new Error("CI status timeout must be between 1000 and 300000 milliseconds");
  return { timeout, sha: options.commitSha.toLowerCase() };
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function mapState(value: unknown): CiCheck["state"] {
  return value === "success" ? "success" : ["failure", "failed", "cancelled", "canceled", "timed_out", "action_required", "startup_failure"].includes(String(value)) ? "failure" : "pending";
}
function aggregate(provider: CiProvider, sha: string, checks: CiCheck[], complete: boolean): CiStatusResult {
  const state = checks.some((check) => check.state === "failure") ? "failure" : !complete || !checks.length || checks.some((check) => check.state === "pending") ? "pending" : "success";
  return Object.freeze({ provider, commitSha: sha, state, completeness: complete ? "complete" : "incomplete", checks: Object.freeze(checks.map((check) => Object.freeze(check))), ...(!complete && { reason: "Provider returned incomplete CI status data." }) });
}

/** Reads CI status for one immutable commit SHA; no workflow or deployment is triggered. */
export function createCiStatusClient(runtime: CiStatusRuntime = {}) {
  const invoke = runtime.run ?? run;
  return {
    async read(options: CiStatusOptions): Promise<CiStatusResult> {
      const { timeout, sha } = validate(options);
      if (options.provider === "github-actions") {
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.repositoryId)) throw new Error("GitHub CI repositoryId must be owner/repository");
        const [checksJson, statusJson] = await Promise.all([
          invoke("gh", ["api", `repos/${options.repositoryId}/commits/${sha}/check-runs?per_page=100`], options.repositoryPath, timeout),
          invoke("gh", ["api", `repos/${options.repositoryId}/commits/${sha}/status?per_page=100`], options.repositoryPath, timeout),
        ]);
        const runs = object(JSON.parse(checksJson));
        const statuses = object(JSON.parse(statusJson));
        if (!runs || !statuses || !Array.isArray(runs.check_runs) || !Array.isArray(statuses.statuses) || !Number.isInteger(runs.total_count) || !Number.isInteger(statuses.total_count)) throw new Error("GitHub returned invalid commit-bound CI data");
        const checks: CiCheck[] = [];
        for (const value of [...runs.check_runs, ...statuses.statuses]) {
          const check = object(value);
          if (!check) throw new Error("GitHub returned invalid CI check data");
          const name = typeof check.name === "string" ? check.name : check.context;
          if (typeof name !== "string") throw new Error("GitHub returned CI check without a name");
          checks.push({ name, state: "conclusion" in check ? check.status !== "completed" ? "pending" : mapState(check.conclusion) : mapState(check.state) });
        }
        return aggregate(options.provider, sha, checks, runs.total_count === runs.check_runs.length && statuses.total_count === statuses.statuses.length);
      }
      if (options.provider !== "gitlab") throw new Error("Unsupported CI provider");
      const project = encodeURIComponent(options.repositoryId);
      const pipelinesJson = await invoke("glab", ["api", "--paginate", `projects/${project}/repository/commits/${sha}/pipelines?per_page=100`], options.repositoryPath, timeout);
      const pipelines: unknown = JSON.parse(pipelinesJson);
      if (!Array.isArray(pipelines)) throw new Error("GitLab returned invalid commit pipeline data");
      const checks = pipelines.map((value): CiCheck => {
        const pipeline = object(value);
        if (!pipeline || (typeof pipeline.id !== "number" && typeof pipeline.id !== "string") || typeof pipeline.status !== "string" || typeof pipeline.sha !== "string") throw new Error("GitLab returned incomplete pipeline data");
        return { name: `pipeline/${pipeline.id}`, state: pipeline.sha.toLowerCase() === sha ? mapState(pipeline.status) : "pending" };
      }).filter((_check, index) => (object(pipelines[index])?.sha as string | undefined)?.toLowerCase() === sha);
      return aggregate(options.provider, sha, checks, pipelines.length > 0);
    },
  };
}
