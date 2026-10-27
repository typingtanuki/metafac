import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";

const execFileAsync = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT = 1024 * 1024;
export const TASK_TRACKER_RESULT = "taskTrackerResult";

export type TaskTrackerProvider = "beads" | "github-projects" | "jira";
export type TaskRecord = { id: string; title: string; status: string; statusCategory?: string; url?: string };
export type TaskTrackerOptions = {
  repositoryPath: string;
  title?: string;
  description?: string;
  taskId?: string;
  externalRef?: string;
  provider?: TaskTrackerProvider;
  timeoutMs?: number;
};
export type TaskTracker = {
  findByExternalRef(options: TaskTrackerOptions): Promise<TaskRecord | undefined>;
  create(options: TaskTrackerOptions): Promise<TaskRecord>;
  read(options: TaskTrackerOptions): Promise<TaskRecord>;
  close(options: TaskTrackerOptions): Promise<TaskRecord>;
};

type TrackerConfig = { taskTracker?: { provider?: TaskTrackerProvider; projectOwner?: string; projectNumber?: number; jiraUrl?: string; jiraProject?: string } };

export type TaskTrackerRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string>;
  request?: typeof fetch;
};

async function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true });
    return stdout.trim();
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean };
    const reason = failure.killed ? "timed out" : failure.code === "ENOENT" ? `${file} is not installed` : "failed";
    throw new Error(`${file} ${reason}`);
  }
}

async function configFor(repositoryPath: string): Promise<TrackerConfig> {
  try {
    const data: unknown = JSON.parse(await readFile(resolve(repositoryPath, ".software-factory.json"), "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as TrackerConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("Could not read .software-factory.json tracker configuration");
  }
}

function configuredProvider(config: TrackerConfig): TaskTrackerProvider | undefined {
  const provider = config.taskTracker?.provider;
  if (provider) {
    if (!["beads", "github-projects", "jira"].includes(provider)) throw new Error("Unknown task tracker provider in .software-factory.json");
    return provider;
  }
  if (config.taskTracker?.projectOwner && config.taskTracker.projectNumber) return "github-projects";
  return undefined;
}

export async function getConfiguredTaskTrackerProvider(repositoryPath: string): Promise<TaskTrackerProvider | undefined> {
  const provider = configuredProvider(await configFor(repositoryPath));
  if (provider) return provider;
  try { await access(resolve(repositoryPath, ".beads")); return "beads"; } catch { /* no local Beads workspace */ }
  if (process.env.JIRA_URL && process.env.JIRA_PROJECT && process.env.JIRA_EMAIL && process.env.JIRA_API_TOKEN) return "jira";
  return undefined;
}

export async function resolveTaskTrackerProvider(repositoryPath: string, explicit?: TaskTrackerProvider): Promise<TaskTrackerProvider> {
  if (explicit) {
    if (!["beads", "github-projects", "jira"].includes(explicit)) throw new Error("Unknown task tracker provider");
    return explicit;
  }
  const provider = await getConfiguredTaskTrackerProvider(repositoryPath);
  if (provider) return provider;
  throw new Error("No task tracker detected. Configure taskTracker.provider in .software-factory.json or select a provider explicitly.");
}

function required(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(message);
  return value.trim();
}
function externalReference(value: unknown): string {
  const reference = required(value, "External reference is required");
  if (!/^[A-Za-z0-9_-]{1,255}$/.test(reference)) throw new Error("External reference must contain only letters, digits, underscores, or hyphens");
  return reference;
}
function timeout(options: TaskTrackerOptions): number {
  const value = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(value) || value < 1000 || value > 300_000) throw new Error("Task tracker timeout must be between 1000 and 300000 milliseconds");
  return value;
}

function beadsTask(json: string): TaskRecord {
  const value: unknown = JSON.parse(json);
  const issue = Array.isArray(value) ? value[0] : value;
  if (!issue || typeof issue !== "object" || typeof issue.id !== "string" || typeof issue.title !== "string" || typeof issue.status !== "string") {
    throw new Error("Beads returned invalid task data");
  }
  return { id: issue.id, title: issue.title, status: issue.status };
}

type GitHubProject = { id: string; items: { nodes: Array<{ id: string; content?: { title?: string; body?: string; number?: number; state?: string; url?: string } }> }; fields: { nodes: Array<{ id: string; name: string; options?: Array<{ id: string; name: string }> }> } };

async function githubProjectItem(options: TaskTrackerOptions, config: TrackerConfig, runtime: TaskTrackerRuntime): Promise<GitHubProject> {
  const owner = required(config.taskTracker?.projectOwner, "GitHub projectOwner is required in .software-factory.json");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) throw new Error("Set GH_TOKEN or GITHUB_TOKEN to access GitHub Projects");
  const number = config.taskTracker?.projectNumber;
  const items: GitHubProject["items"]["nodes"] = [];
  let project: Omit<GitHubProject, "items"> | undefined;
  let cursor: string | null = null;
  do {
    const after = cursor === null ? "" : `, after: ${JSON.stringify(cursor)}`;
    const query = `query { organization(login: ${JSON.stringify(owner)}) { projectV2(number: ${number}) { id title fields(first: 100) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } } items(first: 100${after}) { nodes { id content { ... on DraftIssue { title body } ... on Issue { number title state url } } } pageInfo { hasNextPage endCursor } } } } }`;
    const response = await (runtime.request ?? fetch)("https://api.github.com/graphql", {
      method: "POST", signal: AbortSignal.timeout(timeout(options)),
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? ""}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) throw new Error(`GitHub Projects request failed (HTTP ${response.status})`);
    const payload = await response.json() as any;
    if (payload.errors?.length) throw new Error("GitHub Projects query failed; verify project access and token permissions");
    const page = payload.data?.organization?.projectV2;
    if (!page) throw new Error("GitHub Project was not found or is inaccessible");
    project ??= page;
    items.push(...page.items.nodes);
    if (!page.items.pageInfo?.hasNextPage) break;
    cursor = page.items.pageInfo.endCursor;
    if (typeof cursor !== "string" || !cursor) throw new Error("GitHub Projects returned an invalid pagination cursor");
  } while (true);
  return { ...project!, items: { nodes: items } };
}

function jiraBase(config: TrackerConfig): string {
  const trustedUrl = required(process.env.JIRA_URL, "Set operator-configured JIRA_URL");
  let trusted: URL;
  try { trusted = new URL(trustedUrl); } catch { throw new Error("JIRA_URL must be an absolute HTTPS URL"); }
  if (trusted.protocol !== "https:" || trusted.username || trusted.password || trusted.search || trusted.hash) {
    throw new Error("JIRA_URL must be an absolute HTTPS URL without credentials, query, or fragment");
  }

  const configuredUrl = config.taskTracker?.jiraUrl;
  if (configuredUrl) {
    let configured: URL;
    try { configured = new URL(configuredUrl); } catch { throw new Error("Configured Jira URL must match the operator-configured JIRA_URL"); }
    if (configured.origin !== trusted.origin) throw new Error("Configured Jira URL is not trusted; configure its host through JIRA_URL");
  }
  return trusted.href.replace(/\/$/, "");
}

function jiraAuth(): string {
  const email = required(process.env.JIRA_EMAIL, "Set JIRA_EMAIL");
  const token = required(process.env.JIRA_API_TOKEN, "Set JIRA_API_TOKEN");
  return `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
}

async function jiraRequest(options: TaskTrackerOptions, config: TrackerConfig, runtime: TaskTrackerRuntime, method: string, path: string, body?: unknown): Promise<any> {
  const base = jiraBase(config);
  const response = await (runtime.request ?? fetch)(`${base}/rest/api/3${path}`, {
    method, redirect: "error", signal: AbortSignal.timeout(timeout(options)),
    headers: { Authorization: jiraAuth(), Accept: "application/json", "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`Jira request failed (HTTP ${response.status})`);
  return response.status === 204 ? undefined : response.json();
}

export function createTaskTracker(provider: TaskTrackerProvider, runtime: TaskTrackerRuntime = {}): TaskTracker {
  const exec = runtime.run ?? run;
  return {
    async findByExternalRef(options) {
      const externalRef = externalReference(options.externalRef);
      const config = await configFor(options.repositoryPath);
      if (provider === "beads") {
        const result = await exec("bd", ["-C", options.repositoryPath, "list", "--all", "--external-ref", externalRef, "--json"], options.repositoryPath, timeout(options));
        const issues: unknown = JSON.parse(result);
        if (!Array.isArray(issues)) throw new Error("Beads returned invalid task search data");
        const matches = issues.map((issue) => beadsTask(JSON.stringify(issue)));
        if (matches.length > 1) throw new Error(`Multiple Beads tasks match external reference ${externalRef}`);
        return matches[0];
      }
      if (provider === "github-projects") {
        const project = await githubProjectItem(options, config, runtime);
        const marker = `<!-- software-factory-ref:${externalRef} -->`;
        const matches = project.items.nodes.filter((item) => item.content?.body?.includes(marker));
        if (matches.length > 1) throw new Error("Multiple GitHub Project items use this workflow reference");
        const item = matches[0];
        return item ? { id: item.id, title: item.content?.title ?? "", status: "open" } : undefined;
      }
      const project = required(config.taskTracker?.jiraProject ?? process.env.JIRA_PROJECT, "Jira project key is required");
      const jql = encodeURIComponent(`project = "${project}" AND labels = "${externalRef}"`);
      const result = await jiraRequest(options, config, runtime, "GET", `/search?jql=${jql}&maxResults=2&fields=summary,status`);
      if (!Array.isArray(result.issues)) throw new Error("Jira returned invalid task search data");
      if (result.issues.length > 1) throw new Error("Multiple Jira tasks use this workflow reference");
      const issue = result.issues[0];
      return issue ? { id: issue.key, title: issue.fields.summary, status: issue.fields.status.name, url: `${jiraBase(config)}/browse/${issue.key}` } : undefined;
    },
    async create(options) {
      const title = required(options.title, "Task title is required");
      const description = options.description ?? "";
      const config = await configFor(options.repositoryPath);
      if (provider === "beads") {
        const args = ["-C", options.repositoryPath, "create", "--title", title, "--description", description, "--type", "task"];
        if (options.externalRef) args.push("--external-ref", externalReference(options.externalRef));
        args.push("--silent");
        const id = await exec("bd", args, options.repositoryPath, timeout(options));
        return { id: required(id, "Beads returned no task ID"), title, status: "open" };
      }
      if (provider === "github-projects") {
        const project = await githubProjectItem(options, config, runtime);
        const body = options.externalRef ? `${description}\n\n<!-- software-factory-ref:${externalReference(options.externalRef)} -->` : description;
        const mutation = `mutation { addProjectV2DraftIssue(input: { projectId: ${JSON.stringify(project.id)}, title: ${JSON.stringify(title)}, body: ${JSON.stringify(body)} }) { projectItem { id } } }`;
        const response = await (runtime.request ?? fetch)("https://api.github.com/graphql", { method: "POST", signal: AbortSignal.timeout(timeout(options)), headers: { Authorization: `Bearer ${process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: mutation }) });
        if (!response.ok) throw new Error(`GitHub Projects request failed (HTTP ${response.status})`);
        const result = await response.json() as any;
        if (result.errors?.length) throw new Error("GitHub Projects create failed; verify project access and token permissions");
        const id = result.data?.addProjectV2DraftIssue?.projectItem?.id;
        if (typeof id !== "string") throw new Error("GitHub Projects returned no item ID");
        return { id, title, status: "open" };
      }
      const project = required(config.taskTracker?.jiraProject ?? process.env.JIRA_PROJECT, "Jira project key is required");
      const result = await jiraRequest(options, config, runtime, "POST", "/issue", { fields: { project: { key: project }, summary: title, ...(options.externalRef && { labels: [externalReference(options.externalRef)] }), description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: description }] }] }, issuetype: { name: "Task" } } });
      return { id: result.key, title, status: "open", url: `${jiraBase(config)}/browse/${result.key}` };
    },
    async read(options) {
      const id = required(options.taskId, "Task ID is required");
      const config = await configFor(options.repositoryPath);
      if (provider === "beads") return beadsTask(await exec("bd", ["-C", options.repositoryPath, "show", id, "--json"], options.repositoryPath, timeout(options)));
      if (provider === "github-projects") {
        const project = await githubProjectItem(options, config, runtime);
        const item = project.items.nodes.find((candidate: any) => candidate.id === id || candidate.content?.number?.toString() === id);
        if (!item) throw new Error("GitHub Project item was not found");
        return { id: item.id, title: item.content?.title ?? "", status: item.content?.state?.toLowerCase() ?? "open", url: item.content?.url };
      }
      const result = await jiraRequest(options, config, runtime, "GET", `/issue/${encodeURIComponent(id)}?fields=summary,status`);
      return { id: result.key, title: result.fields.summary, status: result.fields.status.name, statusCategory: result.fields.status.statusCategory?.key, url: `${jiraBase(config)}/browse/${result.key}` };
    },
    async close(options) {
      const current = await this.read(options);
      if (provider === "beads" && current.status.toLowerCase() !== "closed") await exec("bd", ["-C", options.repositoryPath, "close", current.id], options.repositoryPath, timeout(options));
      else if (provider === "github-projects") {
        const config = await configFor(options.repositoryPath);
        const project = await githubProjectItem(options, config, runtime);
        const item = project.items.nodes.find((candidate) => candidate.id === current.id);
        if (!item) throw new Error("GitHub Project item was not found");
        const status = project.fields.nodes.find((field) => field.name.toLowerCase() === "status");
        const done = status?.options?.find((option) => /done|complete|closed/i.test(option.name));
        if (!status || !done) throw new Error("GitHub Project has no Done/Complete/Closed status option");
        const mutation = `mutation { updateProjectV2ItemFieldValue(input: { projectId: ${JSON.stringify(project.id)}, itemId: ${JSON.stringify(current.id)}, fieldId: ${JSON.stringify(status.id)}, value: { singleSelectOptionId: ${JSON.stringify(done.id)} } }) { projectV2Item { id } } }`;
        const response = await (runtime.request ?? fetch)("https://api.github.com/graphql", { method: "POST", signal: AbortSignal.timeout(timeout(options)), headers: { Authorization: `Bearer ${process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: mutation }) });
        if (!response.ok) throw new Error(`GitHub Projects request failed (HTTP ${response.status})`);
        const result = await response.json() as any;
        if (result.errors?.length) throw new Error("GitHub Projects close failed; verify project access and token permissions");
      }
      else if (provider === "jira" && current.statusCategory !== "done") {
        const config = await configFor(options.repositoryPath);
        const transitions = await jiraRequest(options, config, runtime, "GET", `/issue/${encodeURIComponent(current.id)}/transitions`);
        const close = transitions.transitions?.find((item: any) => /done|close|resolve/i.test(item.name));
        if (!close) throw new Error("Jira has no available close/done transition for this task");
        await jiraRequest(options, config, runtime, "POST", `/issue/${encodeURIComponent(current.id)}/transitions`, { transition: { id: close.id } });
      }
      return { ...current, status: "closed" };
    },
  };
}

export async function runTaskTrackerOperation(operation: "create" | "read" | "close", options: TaskTrackerOptions, runtime: TaskTrackerRuntime = {}): Promise<TaskRecord> {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
  const provider = await resolveTaskTrackerProvider(options.repositoryPath, options.provider);
  return createTaskTracker(provider, runtime)[operation](options);
}

function actionOptions(options: import("../workflow/types.js").ActionOptions<TaskTrackerOptions>): TaskTrackerOptions {
  return { ...options, repositoryPath: required(options.repositoryPath, "Repository path is required") };
}

export const createTaskAction: Action<TaskTrackerOptions> = { name: "Create task", description: "Creates a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("create", actionOptions(options))); } };
export const readTaskAction: Action<TaskTrackerOptions> = { name: "Read task", description: "Reads a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("read", actionOptions(options))); } };
export const closeTaskAction: Action<TaskTrackerOptions> = { name: "Close task", description: "Closes a task using the configured or detected task tracker.", async execute(options) { options.context.metadata.set(TASK_TRACKER_RESULT, await runTaskTrackerOperation("close", actionOptions(options))); } };
export const createTaskStep: Step<TaskTrackerOptions> = { name: "Create task", description: "Creates a provider-neutral task using the project's configured tracker.", action: createTaskAction };
export const readTaskStep: Step<TaskTrackerOptions> = { name: "Read task", description: "Reads a provider-neutral task using the project's configured tracker.", action: readTaskAction };
export const closeTaskStep: Step<TaskTrackerOptions> = { name: "Close task", description: "Closes a provider-neutral task using the project's configured tracker.", action: closeTaskAction };
