export type JsonSchema = {
  $schema?: string;
  title?: string;
  description?: string;
  type?: "object" | "string" | "integer" | "number" | "boolean" | "array";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  maxItems?: number;
  uniqueItems?: boolean;
  enum?: readonly (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  oneOf?: JsonSchema[];
};

export type ToolOperationContract = {
  description: string;
  effect: "read-only" | "local-execution" | "local-write" | "network-read" | "remote-write" | "operation-dependent";
  operationEffects?: Record<string, ToolOperationContract["effect"]>;
  credentials: string[];
  input: JsonSchema;
  result: JsonSchema;
};

const schema = <T extends JsonSchema>(value: T): T => ({ $schema: "https://json-schema.org/draft/2020-12/schema", ...value });
const nonEmptyString = (description: string): JsonSchema => ({ type: "string", minLength: 1, pattern: "\\S", description });
const projectPath = nonEmptyString("Path to the local project or repository.");
const timeoutMs: JsonSchema = { type: "integer", minimum: 1_000, maximum: 300_000, description: "Optional operation timeout in milliseconds." };
const optionalTimeout = { timeoutMs };
const commandOutputProperties = {
  outputFile: nonEmptyString("Path to the retained full command output log."),
  lineCount: { type: "integer", minimum: 0, description: "Number of lines in the retained full command output log." },
} satisfies Record<string, JsonSchema>;
const passedResult = (properties: Record<string, JsonSchema>, required: string[]): JsonSchema => schema({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const stringResult = (description: string): JsonSchema => ({ type: "string", description });
const testFrameworkSchema: JsonSchema = { type: "string", enum: ["jest", "node", "junit", "vitest", "playwright"] };
const testScopeSchema: JsonSchema = { type: "string", enum: ["unit", "browser", "end-to-end"] };
const projectValidationCheckSchema: JsonSchema = { type: "string", enum: ["compile", "lint", "tests", "security", "container", "lighthouse"] };
const projectValidationPolicySchema = schema({
  type: "object",
  properties: {
    requiredChecks: { type: "array", items: projectValidationCheckSchema },
    minimumChecks: { type: "integer", minimum: 1 },
  },
  additionalProperties: false,
});
const normalizedProjectValidationPolicySchema: JsonSchema = { ...projectValidationPolicySchema, required: ["requiredChecks"] };

/**
 * JSON Schema contracts for operations suitable for an LLM tool boundary.
 * The underlying functions repeat security-sensitive validation; validate a
 * tool request here before dispatch, then validate outputs before returning
 * them to a model. Effect and credential metadata are policy hints, not grants.
 */
export const agentToolContracts = {
  runCompiler: {
    description: "Run the detected or explicitly selected project compiler/build.",
    effect: "local-execution",
    credentials: [],
    input: schema({
      type: "object",
      properties: { projectPath, compiler: { type: "string", enum: ["tsc", "javac", "gradle"] }, ...optionalTimeout },
      required: ["projectPath"], additionalProperties: false,
    }),
    result: passedResult({
      compiler: { type: "string", enum: ["tsc", "javac", "gradle"] },
      passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Bounded compiler result summary."),
      ...commandOutputProperties,
    }, ["compiler", "passed", "exitCode", "summary"]),
  },
  runLinter: {
    description: "Run one detected or explicitly selected non-mutating project linter.",
    effect: "local-execution",
    credentials: [],
    input: schema({
      type: "object",
      properties: { projectPath, tool: { type: "string", enum: ["eslint", "biome", "ktlint", "prettier"] }, ...optionalTimeout },
      required: ["projectPath"], additionalProperties: false,
    }),
    result: passedResult({
      tool: { type: "string", enum: ["eslint", "biome", "ktlint", "prettier"] },
      passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Bounded linter result summary."),
      ...commandOutputProperties,
    }, ["tool", "passed", "exitCode", "summary"]),
  },
  runUnitTests: {
    description: "Run the detected or explicitly selected project test framework.",
    effect: "local-execution",
    credentials: [],
    input: schema({
      type: "object",
      properties: {
        projectPath,
        framework: testFrameworkSchema,
        scope: testScopeSchema,
        projects: {
          type: "array",
          maxItems: 32,
          uniqueItems: true,
          items: { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" },
        },
        ...optionalTimeout,
      },
      required: ["projectPath"], additionalProperties: false,
    }),
    result: passedResult({
      framework: testFrameworkSchema,
      scope: testScopeSchema,
      passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Bounded test result summary."),
      ...commandOutputProperties,
    }, ["framework", "scope", "passed", "exitCode", "summary"]),
  },
  runProjectValidations: {
    description: "Run detected project checks under an optional caller-selected coverage policy.",
    effect: "local-execution",
    credentials: [],
    input: schema({
      type: "object",
      properties: {
        repositoryPath: projectPath,
        policy: projectValidationPolicySchema,
      },
      required: ["repositoryPath"],
      additionalProperties: false,
    }),
    result: schema({
      type: "object",
      properties: {
        compile: passedResult({ compiler: { type: "string", enum: ["tsc", "javac", "gradle"] }, passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Bounded compiler result summary."), ...commandOutputProperties }, ["compiler", "passed", "exitCode", "summary"]),
        lint: { type: "array", items: passedResult({ tool: { type: "string", enum: ["eslint", "biome", "ktlint", "prettier"] }, passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Linter result summary."), ...commandOutputProperties }, ["tool", "passed", "exitCode", "summary"]) },
        tests: passedResult({ framework: testFrameworkSchema, scope: testScopeSchema, passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Bounded test result summary."), ...commandOutputProperties }, ["framework", "scope", "passed", "exitCode", "summary"]),
        security: passedResult({ tool: { type: "string", enum: ["osv-scanner"] }, policy: { type: "string", enum: ["blocking", "advisory"] }, passed: { type: "boolean" }, vulnerabilityCount: { type: "integer", minimum: 0 }, affectedPackageCount: { type: "integer", minimum: 0 }, summary: stringResult("Security scan summary.") }, ["tool", "policy", "passed", "vulnerabilityCount", "affectedPackageCount", "summary"]),
        container: passedResult({ provider: { type: "string", enum: ["docker", "podman"] }, passed: { type: "boolean" }, exitCode: { type: "integer" }, summary: stringResult("Container check summary."), ...commandOutputProperties }, ["provider", "passed", "exitCode", "summary"]),
        lighthouse: passedResult({ tool: { type: "string", enum: ["lighthouse"] }, passed: { type: "boolean" }, summary: stringResult("Lighthouse result summary.") }, ["tool", "passed", "summary"]),
        outcome: { type: "string", enum: ["checks-run", "no-checks"] },
        checksRun: { type: "array", items: projectValidationCheckSchema },
        policy: normalizedProjectValidationPolicySchema,
        sourceFingerprint: nonEmptyString("Fingerprint of the source checked."),
        sourceStable: { type: "boolean" },
      },
      required: ["outcome", "checksRun", "policy", "sourceFingerprint", "sourceStable"],
      additionalProperties: false,
    }),
  },
  getDiskUsage: {
    description: "Read filesystem usage for an existing local path.",
    effect: "read-only",
    credentials: [],
    input: schema({ type: "object", properties: { path: projectPath }, required: ["path"], additionalProperties: false }),
    result: passedResult({
      path: projectPath, totalBytes: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 }, usedBytes: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 },
      availableBytes: { type: "integer", minimum: 0, maximum: 9_007_199_254_740_991 }, capacityPercent: { type: "number", minimum: 0, maximum: 100 },
    }, ["path", "totalBytes", "usedBytes", "availableBytes", "capacityPercent"]),
  },
  probeDns: {
    description: "Resolve a hostname or IP address with a bounded timeout.",
    effect: "network-read",
    credentials: [],
    input: schema({
      type: "object", properties: { hostname: nonEmptyString("Hostname or IP address to resolve."), timeoutMs: { type: "integer", minimum: 100, maximum: 30_000 } },
      required: ["hostname"], additionalProperties: false,
    }),
    result: passedResult({
      hostname: nonEmptyString("Queried hostname."), addresses: { type: "array", items: stringResult("Resolved IP address.") },
      resolved: { type: "boolean" }, durationMs: { type: "number", minimum: 0 }, errorCode: { type: "string" },
    }, ["hostname", "addresses", "resolved", "durationMs"]),
  },
  probeTcp: {
    description: "Probe TCP reachability for an authorized host and port.",
    effect: "network-read",
    credentials: [],
    input: schema({
      type: "object", properties: {
        host: nonEmptyString("Authorized hostname or IP address."), port: { type: "integer", minimum: 1, maximum: 65_535 },
        timeoutMs: { type: "integer", minimum: 100, maximum: 30_000 },
      }, required: ["host", "port"], additionalProperties: false,
    }),
    result: passedResult({
      host: nonEmptyString("Queried host."), port: { type: "integer", minimum: 1, maximum: 65_535 }, reachable: { type: "boolean" },
      durationMs: { type: "number", minimum: 0 }, errorCode: { type: "string" },
    }, ["host", "port", "reachable", "durationMs"]),
  },
  runTaskTrackerOperation: {
    description: "Create, read, or close a task using the configured Beads, GitHub Projects, or Jira provider.",
    effect: "operation-dependent",
    credentials: ["GH_TOKEN or GITHUB_TOKEN for GitHub Projects", "JIRA_URL, JIRA_PROJECT, JIRA_EMAIL, and JIRA_API_TOKEN for Jira"],
    input: schema({
      oneOf: [
        schema({ type: "object", properties: { operation: { type: "string", enum: ["create"] }, repositoryPath: projectPath, title: nonEmptyString("Task title."), description: { type: "string" }, externalRef: { type: "string", minLength: 1, maxLength: 255, pattern: "^[A-Za-z0-9_-]+$" }, provider: { type: "string", enum: ["beads", "github-projects", "jira"] }, timeoutMs }, required: ["operation", "repositoryPath", "title"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["read"] }, repositoryPath: projectPath, taskId: nonEmptyString("Task identifier."), provider: { type: "string", enum: ["beads", "github-projects", "jira"] }, timeoutMs }, required: ["operation", "repositoryPath", "taskId"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["close"] }, repositoryPath: projectPath, taskId: nonEmptyString("Task identifier."), provider: { type: "string", enum: ["beads", "github-projects", "jira"] }, timeoutMs }, required: ["operation", "repositoryPath", "taskId"], additionalProperties: false }),
      ],
    }),
    operationEffects: { create: "operation-dependent", read: "operation-dependent", close: "operation-dependent" },
    result: passedResult({
      id: nonEmptyString("Provider task identifier."), title: { type: "string" }, status: nonEmptyString("Provider task status."),
      statusCategory: { type: "string" }, url: { type: "string" },
    }, ["id", "title", "status"]),
  },
  runPullRequestOperation: {
    description: "Create, read, inspect checks for, or merge a GitHub pull request.",
    effect: "operation-dependent",
    credentials: ["Authenticated gh CLI"],
    input: schema({
      oneOf: [
        schema({ type: "object", properties: { operation: { type: "string", enum: ["create"] }, repositoryPath: projectPath, provider: { type: "string", enum: ["github"] }, title: nonEmptyString("Pull request title."), body: { type: "string" }, base: { type: "string" }, head: { type: "string" }, timeoutMs }, required: ["operation", "repositoryPath", "title"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["read"] }, repositoryPath: projectPath, provider: { type: "string", enum: ["github"] }, pullRequestId: nonEmptyString("Pull request identifier."), timeoutMs }, required: ["operation", "repositoryPath", "pullRequestId"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["checks"] }, repositoryPath: projectPath, provider: { type: "string", enum: ["github"] }, pullRequestId: nonEmptyString("Pull request identifier."), timeoutMs }, required: ["operation", "repositoryPath", "pullRequestId"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["merge"] }, repositoryPath: projectPath, provider: { type: "string", enum: ["github"] }, pullRequestId: nonEmptyString("Pull request identifier."), mergeMethod: { type: "string", enum: ["merge", "squash", "rebase"] }, timeoutMs }, required: ["operation", "repositoryPath", "pullRequestId"], additionalProperties: false }),
      ],
    }),
    operationEffects: { create: "remote-write", read: "network-read", checks: "network-read", merge: "remote-write" },
    result: schema({
      oneOf: [
        passedResult({ id: nonEmptyString("Pull request number."), title: { type: "string" }, state: { type: "string" }, url: { type: "string" }, headSha: { type: "string" }, baseRepository: { type: "string" } }, ["id", "title", "state", "url"]),
        passedResult({
          state: { type: "string", enum: ["success", "failure", "pending"] }, checkedSha: nonEmptyString("SHA checked."),
          currentHeadSha: nonEmptyString("Current pull-request head SHA."), checks: { type: "array", items: { type: "object", additionalProperties: true } }, reason: { type: "string" },
        }, ["state", "checkedSha", "currentHeadSha", "checks"]),
      ],
    }),
  },
  readGitHubContext: {
    description: "Read bounded GitHub issue, pull-request review, and failed Actions context for an explicit repository and revision.",
    effect: "network-read",
    credentials: ["Authenticated gh CLI"],
    input: schema({
      oneOf: [
        schema({ type: "object", properties: { operation: { type: "string", enum: ["issue"] }, repositoryPath: projectPath, issueNumber: { type: "integer", minimum: 1 }, timeoutMs }, required: ["operation", "repositoryPath", "issueNumber"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["pullRequest"] }, repositoryPath: projectPath, pullRequestNumber: { type: "integer", minimum: 1 }, timeoutMs }, required: ["operation", "repositoryPath", "pullRequestNumber"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["reviewComments"] }, repositoryPath: projectPath, pullRequestNumber: { type: "integer", minimum: 1 }, expectedHeadSha: { type: "string", pattern: "^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$" }, maxItems: { type: "integer", minimum: 1, maximum: 100 }, timeoutMs }, required: ["operation", "repositoryPath", "pullRequestNumber", "expectedHeadSha"], additionalProperties: false }),
        schema({ type: "object", properties: { operation: { type: "string", enum: ["failedActionsRun"] }, repositoryPath: projectPath, runId: { type: "integer", minimum: 1 }, expectedHeadSha: { type: "string", pattern: "^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$" }, timeoutMs }, required: ["operation", "repositoryPath", "runId", "expectedHeadSha"], additionalProperties: false }),
      ],
    }),
    operationEffects: { issue: "network-read", pullRequest: "network-read", reviewComments: "network-read", failedActionsRun: "network-read" },
    result: schema({
      oneOf: [
        passedResult({
          repository: nonEmptyString("Resolved GitHub repository."), number: { type: "integer", minimum: 1 }, title: { type: "string" }, state: { type: "string" },
          body: { type: "string", maxLength: 4000 }, bodyTruncated: { type: "boolean" }, url: { type: "string" }, author: { type: "string" },
          labels: { type: "array", items: { type: "string" } }, labelsTruncated: { type: "boolean" }, isPullRequest: { type: "boolean" },
        }, ["repository", "number", "title", "state", "body", "bodyTruncated", "url", "author", "labels", "labelsTruncated", "isPullRequest"]),
        passedResult({
          repository: nonEmptyString("Resolved GitHub repository."), number: { type: "integer", minimum: 1 }, title: { type: "string" }, state: { type: "string" },
          body: { type: "string", maxLength: 4000 }, bodyTruncated: { type: "boolean" }, url: { type: "string" }, author: { type: "string" },
          labels: { type: "array", items: { type: "string" } }, labelsTruncated: { type: "boolean" }, isPullRequest: { type: "boolean", enum: [true] },
          headSha: { type: "string" }, baseSha: { type: "string" }, headBranch: { type: "string" }, baseBranch: { type: "string" }, headRepository: { type: "string" },
        }, ["repository", "number", "title", "state", "body", "bodyTruncated", "url", "author", "labels", "labelsTruncated", "isPullRequest", "headSha", "baseSha", "headBranch", "baseBranch"]),
        passedResult({
          repository: nonEmptyString("Resolved GitHub repository."), pullRequestNumber: { type: "integer", minimum: 1 }, headSha: { type: "string" },
          comments: { type: "array", items: { type: "object", properties: {
            id: { type: "integer", minimum: 1 }, author: { type: "string" }, path: { type: "string" }, body: { type: "string", maxLength: 2000 },
            bodyTruncated: { type: "boolean" }, commitSha: { type: "string" }, createdAt: { type: "string" }, updatedAt: { type: "string" }, inReplyToId: { type: "integer", minimum: 1 },
          }, required: ["id", "author", "path", "body", "bodyTruncated", "commitSha", "createdAt", "updatedAt"], additionalProperties: false } }, truncated: { type: "boolean" },
        }, ["repository", "pullRequestNumber", "headSha", "comments", "truncated"]),
        passedResult({
          repository: nonEmptyString("Resolved GitHub repository."), runId: { type: "integer", minimum: 1 }, headSha: { type: "string" },
          workflowName: { type: "string" }, event: { type: "string" }, conclusion: { type: "string" }, url: { type: "string" },
          jobs: { type: "array", items: { type: "object", properties: {
            name: { type: "string", maxLength: 200 }, nameTruncated: { type: "boolean" }, conclusion: { type: "string" },
            failedSteps: { type: "array", items: { type: "object", properties: { name: { type: "string", maxLength: 200 }, nameTruncated: { type: "boolean" }, conclusion: { type: "string" } }, required: ["name", "nameTruncated", "conclusion"], additionalProperties: false } },
            stepsTruncated: { type: "boolean" },
          }, required: ["name", "conclusion", "failedSteps", "stepsTruncated"], additionalProperties: false } }, jobsTruncated: { type: "boolean" },
          logSummary: { type: "string", maxLength: 8000 }, logTruncated: { type: "boolean" },
        }, ["repository", "runId", "headSha", "workflowName", "event", "conclusion", "url", "jobs", "jobsTruncated", "logSummary", "logTruncated"]),
      ],
    }),
  },
  executeRemoteCommand: {
    description: "Run a caller-specified command on a declared SSH host.",
    effect: "remote-write",
    credentials: ["Operator-managed SSH configuration or agent credentials"],
    input: schema({
      type: "object", properties: {
        host: nonEmptyString("Declared SSH host or IP."), username: { type: "string" }, port: { type: "integer", minimum: 1, maximum: 65_535 },
        timeoutMs, command: nonEmptyString("Trusted command to run remotely."),
      }, required: ["host", "command"], additionalProperties: false,
    }),
    result: passedResult({ stdout: { type: "string" }, stderr: { type: "string" } }, ["stdout", "stderr"]),
  },
  commitReviewedChanges: {
    description: "Commit local changes only when the source matches the reviewed fingerprint.",
    effect: "local-write",
    credentials: [],
    input: schema({
      type: "object", properties: {
        repositoryPath: projectPath, message: nonEmptyString("Commit message."), expectedSource: nonEmptyString("Reviewed source fingerprint."), previousCommitId: { type: "string" },
      }, required: ["repositoryPath", "message", "expectedSource"], additionalProperties: false,
    }),
    result: passedResult({ commitId: nonEmptyString("Created or recovered commit ID."), alreadyCommitted: { type: "boolean" } }, ["commitId", "alreadyCommitted"]),
  },
} as const satisfies Record<string, ToolOperationContract>;

export type AgentToolName = keyof typeof agentToolContracts;
export type AgentToolStage = "input" | "result";

/** Validate a tool-boundary value against the published JSON Schema subset. */
export function validateAgentToolValue(name: AgentToolName, stage: AgentToolStage, value: unknown): string[] {
  const contract = agentToolContracts[name];
  return validateSchemaValue(stage === "input" ? contract.input : contract.result, value, "$");
}

function validateSchemaValue(schemaValue: JsonSchema, value: unknown, path: string): string[] {
  if (schemaValue.oneOf) {
    const validBranches = schemaValue.oneOf.filter((branch) => validateSchemaValue(branch, value, path).length === 0);
    return validBranches.length === 1 ? [] : [`${path} must match exactly one allowed result shape`];
  }
  if (schemaValue.enum && !schemaValue.enum.some((choice) => choice === value)) return [`${path} must be one of ${schemaValue.enum.join(", ")}`];
  if (schemaValue.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${path} must be an object`];
    const record = value as Record<string, unknown>;
    const errors = (schemaValue.required ?? []).filter((key) => !Object.hasOwn(record, key)).map((key) => `${path}.${key} is required`);
    for (const [key, propertySchema] of Object.entries(schemaValue.properties ?? {})) {
      if (Object.hasOwn(record, key)) errors.push(...validateSchemaValue(propertySchema, record[key], `${path}.${key}`));
    }
    if (schemaValue.additionalProperties === false) {
      for (const key of Object.keys(record)) if (!(key in (schemaValue.properties ?? {}))) errors.push(`${path}.${key} is not allowed`);
    }
    return errors;
  }
  if (schemaValue.type === "array") {
    if (!Array.isArray(value)) return [`${path} must be an array`];
    return schemaValue.items ? value.flatMap((item, index) => validateSchemaValue(schemaValue.items!, item, `${path}[${index}]`)) : [];
  }
  if (schemaValue.type === "string") {
    if (typeof value !== "string") return [`${path} must be a string`];
    const errors: string[] = [];
    if (schemaValue.minLength !== undefined && value.length < schemaValue.minLength) errors.push(`${path} is too short`);
    if (schemaValue.maxLength !== undefined && value.length > schemaValue.maxLength) errors.push(`${path} is too long`);
    if (schemaValue.pattern && !new RegExp(schemaValue.pattern).test(value)) errors.push(`${path} has an invalid format`);
    return errors;
  }
  if (schemaValue.type === "integer" && (typeof value !== "number" || !Number.isInteger(value))) return [`${path} must be an integer`];
  if (schemaValue.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return [`${path} must be a number`];
  if ((schemaValue.type === "integer" || schemaValue.type === "number") && typeof value === "number") {
    const errors: string[] = [];
    if (schemaValue.minimum !== undefined && value < schemaValue.minimum) errors.push(`${path} must be at least ${schemaValue.minimum}`);
    if (schemaValue.maximum !== undefined && value > schemaValue.maximum) errors.push(`${path} must be at most ${schemaValue.maximum}`);
    return errors;
  }
  if (schemaValue.type === "boolean" && typeof value !== "boolean") return [`${path} must be a boolean`];
  return [];
}
