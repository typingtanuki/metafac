import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export type LighthouseResult = { tool: "lighthouse"; passed: boolean; summary: string };
export type LighthouseRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
type Config = { lighthouse?: { url?: unknown; timeoutMs?: unknown } };

export async function runConfiguredLighthouse(repositoryPath: string, runtime: LighthouseRuntime = {}): Promise<LighthouseResult | undefined> {
  let config: Config;
  try { config = JSON.parse(await readFile(join(resolve(repositoryPath), ".software-factory.json"), "utf8")) as Config; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Could not read .software-factory.json Lighthouse configuration");
  }
  if (config.lighthouse === undefined) return undefined;
  const { url, timeoutMs = 120_000 } = config.lighthouse;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) throw new Error("lighthouse.url must be an HTTP(S) URL");
  if (!Number.isInteger(timeoutMs) || (timeoutMs as number) < 1000 || (timeoutMs as number) > MAX_TIMEOUT_MS) throw new Error(`Lighthouse timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  const run = runtime.run ?? (async (file: string, args: string[], cwd: string, timeout: number) => {
    try { const out = await execFileAsync(file, args, { cwd, timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }); return { exitCode: 0, stdout: out.stdout, stderr: out.stderr }; }
    catch (error) { const e = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string }; if (e.killed) throw new Error("Lighthouse audit timed out"); if (e.code === "ENOENT") throw new Error("Lighthouse is not installed; install it in the project to enable this check"); return { exitCode: typeof e.code === "number" ? e.code : 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" }; }
  });
  const result = await run("npm", ["exec", "--offline", "--", "lighthouse", url, "--output=json", "--chrome-flags=--headless --no-sandbox"], resolve(repositoryPath), timeoutMs as number);
  if (result.exitCode !== 0) return { tool: "lighthouse", passed: false, summary: `Lighthouse failed (exit ${result.exitCode})${processDiagnostics(result)}` };
  let report: { categories?: Record<string, { score?: number | null }> };
  try { report = JSON.parse(result.stdout ?? "") as typeof report; } catch { throw new Error("Lighthouse returned invalid JSON output"); }
  const scores = ["accessibility", "performance", "seo", "best-practices"].map((category) => `${category} ${Math.round((report.categories?.[category]?.score ?? 0) * 100)}`);
  return { tool: "lighthouse", passed: true, summary: `Lighthouse audit completed: ${scores.join(", ")}` };
}
