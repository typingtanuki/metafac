import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_LOG_BYTES = 512 * 1024;
const MAX_LOG_CHARS = 8_000;
const MAX_TEXT_CHARS = 4_000;
const MAX_COLLECTION_ITEMS = 100;
const SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export type GitHubContextOptions = { repositoryPath: string; timeoutMs?: number };
export type GitHubContextRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string> };
export type GitHubIssueContext = {
  repository: string;
  number: number;
  title: string;
  state: string;
  body: string;
  bodyTruncated: boolean;
  url: string;
  author: string;
  labels: string[];
  labelsTruncated: boolean;
  isPullRequest: boolean;
};
export type GitHubPullRequestContext = GitHubIssueContext & {
  isPullRequest: true;
  headSha: string;
  baseSha: string;
  headBranch: string;
  baseBranch: string;
  headRepository?: string;
};
export type GitHubReviewComment = {
  id: number;
  author: string;
  path: string;
  body: string;
  bodyTruncated: boolean;
  commitSha: string;
  createdAt: string;
  updatedAt: string;
  inReplyToId?: number;
};
export type GitHubReviewComments = {
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  comments: GitHubReviewComment[];
  truncated: boolean;
};
export type GitHubFailedActionStep = { name: string; nameTruncated: boolean; conclusion: string };
export type GitHubFailedActionJob = {
  name: string;
  nameTruncated: boolean;
  conclusion: string;
  failedSteps: GitHubFailedActionStep[];
  stepsTruncated: boolean;
};
export type GitHubFailedActionsContext = {
  repository: string;
  runId: number;
  headSha: string;
  workflowName: string;
  event: string;
  conclusion: string;
  url: string;
  jobs: GitHubFailedActionJob[];
  jobsTruncated: boolean;
  logSummary: string;
  logTruncated: boolean;
};
export type GitHubContextClient = {
  readIssue(options: GitHubContextOptions & { issueNumber: number }): Promise<GitHubIssueContext>;
  readPullRequest(options: GitHubContextOptions & { pullRequestNumber: number }): Promise<GitHubPullRequestContext>;
  readReviewComments(options: GitHubContextOptions & { pullRequestNumber: number; expectedHeadSha: string; maxItems?: number }): Promise<GitHubReviewComments>;
  readFailedActionsRun(options: GitHubContextOptions & { runId: number; expectedHeadSha: string }): Promise<GitHubFailedActionsContext>;
};

type RuntimeRecord = Record<string, unknown>;

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(`${label} is required`);
  return value.trim();
}
function positiveId(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive safe integer`);
  return value;
}
function validateSha(value: string): string {
  const sha = requiredText(value, "Expected head SHA");
  if (!SHA_PATTERN.test(sha)) throw new Error("Expected head SHA must be a full Git SHA");
  return sha.toLowerCase();
}
function operationTimeout(options: GitHubContextOptions): number {
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > MAX_TIMEOUT_MS) throw new Error(`GitHub context timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return timeoutMs;
}
function boundedText(value: unknown, label: string, maxChars = MAX_TEXT_CHARS): { text: string; truncated: boolean } {
  if (typeof value !== "string") throw new Error(`GitHub returned incomplete ${label}`);
  return { text: value.slice(0, maxChars), truncated: value.length > maxChars };
}
function parseObject(json: string, label: string): RuntimeRecord {
  const value: unknown = JSON.parse(json);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`GitHub returned invalid ${label} data`);
  return value as RuntimeRecord;
}
function parseRepo(json: string): string {
  const repository = requiredText(parseObject(json, "repository").nameWithOwner, "GitHub repository name");
  if (!REPOSITORY_PATTERN.test(repository)) throw new Error("GitHub returned an invalid repository name");
  return repository;
}
function stringField(record: RuntimeRecord, field: string, label: string): string {
  return requiredText(record[field], `${label} ${field}`);
}
function readIssueRecord(record: RuntimeRecord, repository: string): GitHubIssueContext {
  const number = positiveId(record.number as number, "Issue number");
  const body = boundedText(record.body ?? "", "issue body");
  const labels = record.labels;
  if (!Array.isArray(labels) || labels.some((label) => typeof label !== "string")) throw new Error("GitHub returned invalid issue labels");
  const parsedLabels = labels as string[];
  const author = stringField(record, "author", "Issue");
  if (typeof record.isPullRequest !== "boolean") throw new Error("GitHub returned incomplete issue pull-request marker");
  return {
    repository,
    number,
    title: stringField(record, "title", "Issue"),
    state: stringField(record, "state", "Issue"),
    body: body.text,
    bodyTruncated: body.truncated,
    url: stringField(record, "url", "Issue"),
    author,
    labels: parsedLabels.slice(0, 20),
    labelsTruncated: parsedLabels.length > 20,
    isPullRequest: record.isPullRequest,
  };
}
function parsePullRequestRecord(record: RuntimeRecord, repository: string): GitHubPullRequestContext {
  const common = readIssueRecord({ ...record, isPullRequest: true }, repository);
  const base = record.base;
  const head = record.head;
  if (!base || typeof base !== "object" || Array.isArray(base) || !head || typeof head !== "object" || Array.isArray(head)) throw new Error("GitHub returned incomplete pull request refs");
  const baseRecord = base as RuntimeRecord;
  const headRecord = head as RuntimeRecord;
  const baseRepository = stringField(baseRecord, "repository", "Pull request base");
  if (baseRepository.toLowerCase() !== repository.toLowerCase()) throw new Error(`Pull request base repository ${baseRepository} does not match selected repository ${repository}`);
  const headRepository = headRecord.repository == null
    ? undefined
    : requiredText(headRecord.repository, "Pull request head repository");
  const headSha = validateSha(stringField(headRecord, "sha", "Pull request head"));
  const baseSha = validateSha(stringField(baseRecord, "sha", "Pull request base"));
  return {
    ...common,
    isPullRequest: true,
    headSha,
    baseSha,
    headBranch: stringField(headRecord, "ref", "Pull request head"),
    baseBranch: stringField(baseRecord, "ref", "Pull request base"),
    ...(headRepository && { headRepository }),
  };
}
function commentsFromResponse(json: string, maxItems: number): { comments: GitHubReviewComment[]; truncated: boolean } {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) throw new Error("GitHub returned invalid pull request review comments");
  const comments = value.map((entry): GitHubReviewComment => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("GitHub returned invalid pull request review comment");
    const comment = entry as RuntimeRecord;
    const body = boundedText(comment.body, "review comment body", 2_000);
    const inReplyToId = comment.in_reply_to_id;
    return {
      id: positiveId(comment.id as number, "Review comment ID"),
      author: stringField(comment, "author", "Review comment"),
      path: stringField(comment, "path", "Review comment"),
      body: body.text,
      bodyTruncated: body.truncated,
      commitSha: validateSha(stringField(comment, "commitSha", "Review comment")),
      createdAt: stringField(comment, "createdAt", "Review comment"),
      updatedAt: stringField(comment, "updatedAt", "Review comment"),
      ...(typeof inReplyToId === "number" && { inReplyToId: positiveId(inReplyToId, "Review reply ID") }),
    };
  });
  return { comments: comments.slice(0, maxItems), truncated: comments.length > maxItems || comments.length >= MAX_COLLECTION_ITEMS };
}
function failedActionJobs(json: string): { jobs: GitHubFailedActionJob[]; truncated: boolean } {
  const record = parseObject(json, "workflow jobs");
  if (!Array.isArray(record.jobs) || typeof record.total_count !== "number" || !Number.isSafeInteger(record.total_count) || record.total_count < 0) throw new Error("GitHub returned incomplete workflow jobs");
  const allJobs = record.jobs.map((entry): GitHubFailedActionJob | undefined => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("GitHub returned invalid workflow job");
    const job = entry as RuntimeRecord;
    if (typeof job.name !== "string" || typeof job.nameTruncated !== "boolean" || !Array.isArray(job.steps) || typeof job.stepsTruncated !== "boolean") throw new Error("GitHub returned incomplete workflow job");
    const failedSteps = job.steps.flatMap((step) => {
      if (!step || typeof step !== "object" || Array.isArray(step)) throw new Error("GitHub returned invalid workflow step");
      const value = step as RuntimeRecord;
      if (typeof value.name !== "string" || typeof value.nameTruncated !== "boolean") throw new Error("GitHub returned incomplete workflow step");
      const conclusion = typeof value.conclusion === "string" ? value.conclusion : "";
      return ["failure", "timed_out", "action_required", "startup_failure"].includes(conclusion)
        ? [{ name: value.name, nameTruncated: value.nameTruncated, conclusion }]
        : [];
    });
    const conclusion = typeof job.conclusion === "string" ? job.conclusion : "";
    if (!["failure", "timed_out", "action_required", "startup_failure"].includes(conclusion)) return undefined;
    return { name: job.name, nameTruncated: job.nameTruncated, conclusion, failedSteps, stepsTruncated: job.stepsTruncated };
  }).filter((job): job is GitHubFailedActionJob => job !== undefined);
  return { jobs: allJobs.slice(0, 20), truncated: record.total_count > record.jobs.length || allJobs.length > 20 || record.jobs.length === MAX_COLLECTION_ITEMS };
}
function clipLog(text: string, truncated: boolean): { summary: string; truncated: boolean } {
  const suffix = truncated ? "\n[log output truncated]" : "";
  const available = Math.max(0, MAX_LOG_CHARS - suffix.length);
  const summary = text.length > available ? text.slice(-available) : text;
  return { summary: `${summary}${suffix}`.trim(), truncated: truncated || text.length > available };
}

async function run(file: string, args: string[], cwd: string, timeoutMs: number): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_RESPONSE_BYTES, windowsHide: true });
    return stdout.trim();
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { killed?: boolean };
    const reason = details.killed ? "timed out" : details.code === "ENOENT" ? `${file} is not installed` : "failed";
    throw new Error(`${file} ${reason}`);
  }
}
function runBoundedLogs(file: string, args: string[], cwd: string, timeoutMs: number): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let bytesKept = 0;
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    timer.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      if (bytesKept + chunk.length > MAX_LOG_BYTES) truncated = true;
      if (chunk.length >= MAX_LOG_BYTES) {
        chunks.splice(0, chunks.length, chunk.subarray(chunk.length - MAX_LOG_BYTES));
        bytesKept = MAX_LOG_BYTES;
        return;
      }
      while (bytesKept + chunk.length > MAX_LOG_BYTES) {
        const excess = bytesKept + chunk.length - MAX_LOG_BYTES;
        const first = chunks[0]!;
        if (first.length <= excess) {
          chunks.shift();
          bytesKept -= first.length;
        } else {
          chunks[0] = first.subarray(excess);
          bytesKept -= excess;
        }
      }
      chunks.push(chunk);
      bytesKept += chunk.length;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      const details = error as NodeJS.ErrnoException;
      reject(details.code === "ENOENT" ? new Error(`${file} is not installed`) : new Error(`${file} failed`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`${file} timed out`));
      if (code !== 0) return reject(new Error(`${file} failed`));
      resolvePromise({ text: Buffer.concat(chunks).toString("utf8"), truncated });
    });
  });
}

export function createGitHubContextClient(runtime: GitHubContextRuntime = {}): GitHubContextClient {
  const invoke = runtime.run ?? run;
  async function repository(options: GitHubContextOptions): Promise<{ name: string; cwd: string; timeoutMs: number }> {
    const cwd = requiredText(options.repositoryPath, "Repository path");
    const timeoutMs = operationTimeout(options);
    const name = parseRepo(await invoke("gh", ["repo", "view", "--json", "nameWithOwner"], cwd, timeoutMs));
    return { name, cwd, timeoutMs };
  }
  async function readPullRequest(repo: { name: string; cwd: string; timeoutMs: number }, pullRequestNumber: number): Promise<GitHubPullRequestContext> {
    const number = positiveId(pullRequestNumber, "Pull request number");
    const query = "{number,title,state,body:((.body // \"\")[0:4001]),url:.html_url,author:.user.login,labels:[.labels[:21][].name],head:{sha:.head.sha,ref:.head.ref,repository:.head.repo.full_name},base:{sha:.base.sha,ref:.base.ref,repository:.base.repo.full_name}}";
    const json = await invoke("gh", ["api", `repos/${repo.name}/pulls/${number}`, "--jq", query], repo.cwd, repo.timeoutMs);
    const context = parsePullRequestRecord(parseObject(json, "pull request"), repo.name);
    if (context.number !== number) throw new Error(`GitHub returned pull request ${context.number} for requested pull request ${number}`);
    return context;
  }
  return {
    async readIssue(options) {
      const number = positiveId(options.issueNumber, "Issue number");
      const repo = await repository(options);
      const query = "{number,title,state,body:((.body // \"\")[0:4001]),url:.html_url,author:.user.login,labels:[.labels[:21][].name],isPullRequest:(.pull_request != null)}";
      const json = await invoke("gh", ["api", `repos/${repo.name}/issues/${number}`, "--jq", query], repo.cwd, repo.timeoutMs);
      const context = readIssueRecord(parseObject(json, "issue"), repo.name);
      if (context.number !== number) throw new Error(`GitHub returned issue ${context.number} for requested issue ${number}`);
      return context;
    },
    async readPullRequest(options) {
      const number = positiveId(options.pullRequestNumber, "Pull request number");
      const repo = await repository(options);
      return readPullRequest(repo, number);
    },
    async readReviewComments(options) {
      const number = positiveId(options.pullRequestNumber, "Pull request number");
      const expectedHeadSha = validateSha(options.expectedHeadSha);
      const maxItems = options.maxItems ?? 50;
      if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_COLLECTION_ITEMS) throw new Error(`Review comment limit must be between 1 and ${MAX_COLLECTION_ITEMS}`);
      const repo = await repository(options);
      const initial = await readPullRequest(repo, number);
      if (initial.headSha !== expectedHeadSha) throw new Error(`Pull request head changed: expected ${expectedHeadSha}, found ${initial.headSha}`);
      const query = "[.[] | {id,author:.user.login,path,body:(.body[0:2001]),commitSha:.commit_id,createdAt:.created_at,updatedAt:.updated_at,in_reply_to_id}]";
      const json = await invoke("gh", ["api", `repos/${repo.name}/pulls/${number}/comments?per_page=100`, "--jq", query], repo.cwd, repo.timeoutMs);
      const comments = commentsFromResponse(json, maxItems);
      const current = await readPullRequest(repo, number);
      if (current.headSha !== expectedHeadSha) throw new Error(`Pull request head changed while reading comments: expected ${expectedHeadSha}, found ${current.headSha}`);
      return { repository: repo.name, pullRequestNumber: number, headSha: expectedHeadSha, ...comments };
    },
    async readFailedActionsRun(options) {
      const runId = positiveId(options.runId, "Actions run ID");
      const expectedHeadSha = validateSha(options.expectedHeadSha);
      const repo = await repository(options);
      const runQuery = "{id,head_sha,workflow_name,event,conclusion,html_url,repository:.repository.full_name}";
      const runJson = await invoke("gh", ["api", `repos/${repo.name}/actions/runs/${runId}`, "--jq", runQuery], repo.cwd, repo.timeoutMs);
      const actionRun = parseObject(runJson, "Actions run");
      const actualRunId = positiveId(actionRun.id as number, "Actions run ID");
      if (actualRunId !== runId) throw new Error(`GitHub returned Actions run ${actualRunId} for requested run ${runId}`);
      const actualRepository = stringField(actionRun, "repository", "Actions run");
      if (actualRepository.toLowerCase() !== repo.name.toLowerCase()) throw new Error(`Actions run repository ${actualRepository} does not match selected repository ${repo.name}`);
      const headSha = validateSha(stringField(actionRun, "head_sha", "Actions run"));
      if (headSha !== expectedHeadSha) throw new Error(`Actions run head changed: expected ${expectedHeadSha}, found ${headSha}`);
      const workflowName = stringField(actionRun, "workflow_name", "Actions run");
      const event = stringField(actionRun, "event", "Actions run");
      const conclusion = stringField(actionRun, "conclusion", "Actions run");
      if (!["failure", "timed_out", "action_required", "startup_failure"].includes(conclusion)) throw new Error(`Actions run ${runId} has conclusion ${conclusion}; failed-run evidence was requested`);
      const url = stringField(actionRun, "html_url", "Actions run");
      const jobsQuery = "{total_count,jobs:[.jobs[:100][] | {name:(.name[0:200]),nameTruncated:(.name|length>200),conclusion,steps:[.steps[:20][] | {name:(.name[0:200]),nameTruncated:(.name|length>200),conclusion}],stepsTruncated:(.steps|length>20)}]}";
      const jobsJson = await invoke("gh", ["api", `repos/${repo.name}/actions/runs/${runId}/jobs?per_page=100`, "--jq", jobsQuery], repo.cwd, repo.timeoutMs);
      const jobs = failedActionJobs(jobsJson);
      const logResult = runtime.run
        ? { text: await invoke("gh", ["run", "view", String(runId), "--repo", repo.name, "--log-failed"], repo.cwd, repo.timeoutMs), truncated: false }
        : await runBoundedLogs("gh", ["run", "view", String(runId), "--repo", repo.name, "--log-failed"], repo.cwd, repo.timeoutMs);
      const logs = clipLog(logResult.text, logResult.truncated);
      return {
        repository: repo.name,
        runId,
        headSha,
        workflowName,
        event,
        conclusion,
        url,
        jobs: jobs.jobs,
        jobsTruncated: jobs.truncated,
        logSummary: logs.summary,
        logTruncated: logs.truncated,
      };
    },
  };
}
