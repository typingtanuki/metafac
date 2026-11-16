import { access, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { runSecretCommand, type HostSecretProvider } from "./secret-command.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

export const MAX_KMP_PUBLICATION_TIMEOUT_MS = 300_000;
const DEFAULT_TIMEOUT_MS = 300_000;
const AUTH_TIMEOUT_MS = 30_000;
const SECRET_TIMEOUT_MS = 30_000;
export type KmpPublicationRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
export type KmpMavenPublicationPlan = Readonly<{ repositoryPath: string; destinationUrl: string; tasks: readonly string[]; sourceFingerprint: string; timeoutMs: number; dryRunSucceeded: true; outputFile?: string; lineCount?: number }>;
export type KmpPublicationCredentialBinding = Readonly<{ name: string; environmentVariable: string }>;
export type KmpPublicationAuthorizationRequest = Readonly<{ destinationUrl: string; tasks: readonly string[]; repositoryPath: string; sourceFingerprint: string }>;
export type KmpPublicationResult = Readonly<{ destinationUrl: string; tasks: readonly string[]; sourceFingerprint: string; exitCode: number; timedOut: boolean; sourceStable: boolean; outcome: "succeeded" | "failed" | "unknown"; launchErrorCode?: string }>;

function validate(rootInput: string, urlInput: string, tasksInput: readonly string[], timeoutMs: number) {
  if (!rootInput?.trim() || rootInput.includes('\0')) throw new Error("Repository path is required");
  if (!isAbsolute(rootInput)) throw new Error("Repository path must be absolute");
  const root = resolve(rootInput);
  let url: URL;
  try { url = new URL(urlInput); } catch { throw new Error("Maven destination must be an HTTPS URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("Maven destination must be HTTPS without credentials, query, or fragment");
  if (!Array.isArray(tasksInput) || tasksInput.length === 0 || tasksInput.some((task) => typeof task !== "string")) throw new Error("At least one fully qualified Maven publication task is required");
  const tasks = [...tasksInput];
  if (new Set(tasks).size !== tasks.length) throw new Error("Publication task names must be unique");
  for (const task of tasks) {
    if (!/^:(?:[A-Za-z0-9_.-]+:)*publish[A-Za-z0-9_]+PublicationTo[A-Za-z0-9_]+Repository$/.test(task) || /(?:^|:)publish(?:All|$)/i.test(task) || /mavenlocal/i.test(task)) throw new Error(`Invalid or aggregate Maven publication task: ${task}`);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_KMP_PUBLICATION_TIMEOUT_MS) throw new Error("Publication timeout is outside the allowed range");
  return { root, url: url.toString(), tasks };
}

function groovyLiteral(text: string): string { return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`; }
export function publicationGuardInitScript(destinationUrl: string, tasks: readonly string[]): string {
  const input = validate(resolve("."), destinationUrl, tasks, DEFAULT_TIMEOUT_MS);
  const selected = input.tasks.map(groovyLiteral).join(", ");
  return `gradle.taskGraph.whenReady { graph ->\n    def selected = [${selected}].toSet()\n    def expectedUrl = ${groovyLiteral(input.url)}\n    def publicationTasks = graph.allTasks.findAll { it.class.name.contains('PublishToMavenRepository') }\n    def selectedTasks = graph.allTasks.findAll { selected.contains(it.path) }\n    if (selectedTasks.size() != selected.size()) throw new GradleException('Selected publication task was not registered')\n    if (publicationTasks.any { !selected.contains(it.path) }) throw new GradleException('Unselected Maven publication task in graph')\n    selectedTasks.each { task ->\n      if (!task.class.name.contains('PublishToMavenRepository')) throw new GradleException('Selected task is not a Maven publication task')\n      def repository = task.repository\n      if (repository == null || repository.url.toString() != expectedUrl) throw new GradleException('Publication repository URL does not match approved destination')\n    }\n  }\n`;
}

async function withGuardScript<T>(input: { root: string; url: string; tasks: string[]; dryRun: boolean }, operation: (command: { file: string; args: string[] }) => Promise<T>): Promise<T> {
  const filename = `.kmp-publication-guard-${randomUUID()}.gradle`;
  const script = join(input.root, filename);
  try {
    await writeFile(script, publicationGuardInitScript(input.url, input.tasks), { flag: "wx" });
    const args = [`--init-script=${filename}`, ...(input.dryRun ? ["--dry-run"] : []), ...input.tasks];
    if (process.platform === "win32") {
      if (args.some((arg) => !/^:(?:[A-Za-z0-9_.-]+:)*publish[A-Za-z0-9_]+PublicationTo[A-Za-z0-9_]+Repository$/.test(arg) && !/^--init-script=\.kmp-publication-guard-[a-f0-9-]+\.gradle$/.test(arg) && arg !== "--dry-run")) throw new Error("Unsafe Windows Gradle batch arguments");
      let wrapper = "gradlew.bat";
      try { await access(join(input.root, wrapper)); }
      catch { wrapper = "gradle.bat"; }
      return await operation({ file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `"${wrapper} ${args.join(" ")}"`] });
    }
    let wrapper = "./gradlew";
    try { await access(join(input.root, "gradlew")); } catch { wrapper = "gradle"; }
    return await operation({ file: wrapper, args });
  } finally { await rm(script, { force: true }); }
}

async function bounded<T>(promise: Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), milliseconds); })]); }
  finally { clearTimeout(timer); }
}

/** Plans exact Maven publication tasks. Project Gradle code remains trusted local code. */
export async function planKmpMavenPublications(options: { repositoryPath: string; destinationUrl: string; tasks: readonly string[]; timeoutMs?: number }, runtime: KmpPublicationRuntime = {}): Promise<KmpMavenPublicationPlan> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const input = validate(options.repositoryPath, options.destinationUrl, options.tasks, timeoutMs);
  const before = await workingTreeFingerprint(input.root);
  let log: CommandRunResult | undefined;
  await withGuardScript({ ...input, dryRun: true }, async ({ file, args }) => {
    log = await (runtime.run ?? ((f, a, cwd, timeout) => runLoggedCommand({ file: f, args: a, cwd, timeoutMs: timeout, tailLines: 30, printTail: false })))(file, args, input.root, timeoutMs);
    if (log.timedOut || log.launchErrorCode || log.exitCode !== 0) throw new Error("Gradle Maven publication dry-run failed");
  });
  if (await workingTreeFingerprint(input.root) !== before) throw new Error("Repository source changed during publication plan");
  return Object.freeze({ repositoryPath: input.root, destinationUrl: input.url, tasks: Object.freeze(input.tasks), sourceFingerprint: before, timeoutMs, dryRunSucceeded: true, ...(log?.outputFile ? { outputFile: log.outputFile, lineCount: log.lineCount ?? 0 } : {}) });
}

/** Direct host operation only; authorization is a host gate, not a sandbox. */
export async function publishKmpMavenPublications(plan: KmpMavenPublicationPlan, credentialBindings: readonly KmpPublicationCredentialBinding[], authorizeDestination: (request: KmpPublicationAuthorizationRequest) => Promise<boolean>, secretProvider: HostSecretProvider): Promise<KmpPublicationResult> {
  const timeoutMs = plan.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const input = validate(plan.repositoryPath, plan.destinationUrl, plan.tasks, timeoutMs);
  if (plan.dryRunSucceeded !== true) throw new Error("A successful dry-run publication plan is required");
  if (!Array.isArray(credentialBindings) || credentialBindings.length < 1 || credentialBindings.length > 32) throw new Error("Publication requires 1 to 32 credential bindings");
  if (await workingTreeFingerprint(input.root) !== plan.sourceFingerprint) throw new Error("Repository source changed since publication plan");
  const request = Object.freeze({ destinationUrl: input.url, tasks: Object.freeze([...input.tasks]), repositoryPath: input.root, sourceFingerprint: plan.sourceFingerprint });
  if (!await bounded(authorizeDestination(request), AUTH_TIMEOUT_MS, "Destination authorization")) throw new Error("Maven publication destination was not authorized");
  if (await workingTreeFingerprint(input.root) !== plan.sourceFingerprint) throw new Error("Repository source changed after destination authorization");
  const result = await withGuardScript({ ...input, dryRun: false }, async ({ file, args }) => {
    const options = { operation: { id: "kmp-maven-publication", purpose: `Publish ${input.url} tasks ${input.tasks.join(",")}`, repositoryPath: input.root }, file, args, cwd: input.root, secrets: credentialBindings, timeoutMs };
    const boundedProvider: HostSecretProvider = {
      getAuthorizedSecret(request) {
        return bounded(secretProvider.getAuthorizedSecret(request), SECRET_TIMEOUT_MS, "Credential authorization");
      },
    };
    return runSecretCommand(options, boundedProvider);
  });
  let sourceStable = false;
  try { sourceStable = await workingTreeFingerprint(input.root) === plan.sourceFingerprint; } catch { sourceStable = false; }
  const outcome = result.launchErrorCode ? "failed" : result.timedOut || result.exitCode !== 0 || !sourceStable ? "unknown" : "succeeded";
  return Object.freeze({ destinationUrl: input.url, tasks: Object.freeze(input.tasks), sourceFingerprint: plan.sourceFingerprint, exitCode: result.exitCode, timedOut: result.timedOut, sourceStable, outcome, ...(result.launchErrorCode ? { launchErrorCode: result.launchErrorCode } : {}) });
}
