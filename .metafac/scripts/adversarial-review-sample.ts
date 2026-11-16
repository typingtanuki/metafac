import { z } from "zod";
import { workingTreeFingerprint } from "../../src/integrations/source-snapshot.js";
import type { Action, Check, Workflow } from "../../src/workflow/types.js";

const categories = ["architecture", "security", "tests"] as const;
const severity = ["critical", "high", "medium", "low"] as const;
const findingSchema = z.object({
  id: z.string().min(1),
  category: z.enum(categories),
  severity: z.enum(severity),
  title: z.string().min(1),
  evidence: z.string().min(1),
  recommendation: z.string().min(1),
}).strict().describe("One source-backed finding from an adversarial review.");
export type AdversarialFinding = z.infer<typeof findingSchema>;
export type ReviewCategory = typeof categories[number];
export type AdversarialReviewOptions = { repositoryPath: string; task: string };
export type AdversarialReviewRequest = {
  repositoryPath: string;
  task: string;
  category: ReviewCategory;
  attempt: number;
  previousFindings: AdversarialFinding[];
};
export type AdversarialReviewDependencies = {
  review(request: AdversarialReviewRequest): Promise<unknown>;
  rework(request: { repositoryPath: string; task: string; attempt: number; findings: AdversarialFinding[] }): Promise<void>;
  escalate(request: { repositoryPath: string; task: string; attempts: number; findings: AdversarialFinding[] }): Promise<void>;
  maxReviewAttempts?: number;
};

const attemptKey = "adversarialReviewAttempt";
const findingsKey = "adversarialReviewFindings";
const sourceKey = "adversarialReviewSourceFingerprint";
const historyKey = "adversarialReviewHistory";
const approvedKey = "adversarialReviewApproved";
const escalationKey = "adversarialReviewEscalated";
const inputSchema = z.object({
  repositoryPath: z.string().min(1),
  task: z.string().min(1),
}).describe("Repository and task reviewed by the caller-owned workflow.");
const contextSchema = z.object({
  [attemptKey]: z.number().int().nonnegative().optional(),
  [findingsKey]: z.array(findingSchema).optional(),
  [historyKey]: z.array(z.object({ attempt: z.number().int().positive(), sourceFingerprint: z.string(), findings: z.array(findingSchema) })).optional(),
}).describe("Current attempt and findings from prior review cycles.");

function createReviewAction(dependencies: AdversarialReviewDependencies): Action<AdversarialReviewOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: "adversarial-review",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Architecture, security, and test review",
      summary: "Runs three read-only, structured reviews against one stable source snapshot.",
      description: "Invokes the caller's independent architecture, security, and test review providers. Findings must be source-backed and schema-valid.",
      resultSchema: { type: "null" }, effects: ["read-only"], credentials: [], requiredTools: [],
    }),
    async run(input, context, runtime) {
      if (!runtime) throw new Error("Adversarial review requires workflow runtime context");
      const attempt = Number(context[attemptKey] ?? 0) + 1;
      const before = await workingTreeFingerprint(input.repositoryPath);
      const previousFindings = context[findingsKey] ?? [];
      const findings: AdversarialFinding[] = [];
      for (const category of categories) {
        const raw = await dependencies.review({ ...input, category, attempt, previousFindings });
        const categoryFindings = z.array(findingSchema).parse(raw);
        if (categoryFindings.some((finding) => finding.category !== category)) {
          throw new Error(`The ${category} reviewer returned a finding assigned to another category`);
        }
        findings.push(...categoryFindings);
      }
      const after = await workingTreeFingerprint(input.repositoryPath);
      if (before !== after) throw new Error("Source changed during adversarial review; discard these findings and review the current snapshot again");
      if (new Set(findings.map((finding) => finding.id)).size !== findings.length) throw new Error("Adversarial review finding IDs must be unique within an attempt");
      const metadata = runtime.workflowContext.metadata;
      const history = context[historyKey] ?? [];
      metadata.set(attemptKey, attempt);
      metadata.set(findingsKey, findings);
      metadata.set(sourceKey, before);
      metadata.set(historyKey, [...history, { attempt, sourceFingerprint: before, findings }]);
      metadata.set(approvedKey, false);
      metadata.set(escalationKey, false);
      return null;
    },
  };
}

function createDispositionCheck(maxAttempts: number): Check<AdversarialReviewOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: "adversarial-review-attempts-remain",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Review retry budget",
      summary: "Allows rework only while a review attempt remains.",
      description: `Allows at most ${maxAttempts} total review attempts before mandatory human escalation.`,
      resultSchema: { type: "boolean" }, effects: ["read-only"], credentials: [], requiredTools: [],
    }),
    evaluate: (_input, context) => Number(context[attemptKey] ?? 0) < maxAttempts || `Review attempt budget exhausted (${maxAttempts}); escalate remaining findings to a human.`,
  };
}

export function createAdversarialReviewWorkflow(dependencies: AdversarialReviewDependencies): Workflow<AdversarialReviewOptions> {
  const maxAttempts = dependencies.maxReviewAttempts ?? 3;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new Error("maxReviewAttempts must be an integer from 1 through 10");
  const actionContext = contextSchema.extend({ [attemptKey]: z.number().optional(), [findingsKey]: z.array(findingSchema).optional(), [sourceKey]: z.string().optional() });
  const approvedCheck: Check<AdversarialReviewOptions, typeof inputSchema, typeof actionContext> = {
    id: "adversarial-review-approved",
    inputSchema,
    contextSchema: actionContext,
    describe: () => ({ title: "Adversarial review approval", summary: "Passes only when all three review categories return no findings.", description: "Routes findings for rework; an empty finding set is the only approval condition.", resultSchema: { type: "boolean" }, effects: ["read-only"], credentials: [], requiredTools: [] }),
    evaluate: async (input, context) => {
      if ((context[findingsKey] ?? []).length !== 0) return "Review findings require rework or human escalation.";
      if (!context[sourceKey]) throw new Error("No source fingerprint is available for review approval");
      if (await workingTreeFingerprint(input.repositoryPath) !== context[sourceKey]) throw new Error("Source changed after review; approval is stale");
      return true;
    },
  };
  const reworkAction: Action<AdversarialReviewOptions, typeof inputSchema, typeof actionContext> = {
    id: "adversarial-review-rework", inputSchema, contextSchema: actionContext,
    describe: () => ({ title: "Rework review findings", summary: "Invokes caller-owned implementation work for the current findings.", description: "The rework callback may modify source; the next review captures a fresh source fingerprint.", resultSchema: { type: "null" }, effects: ["operation-dependent"], credentials: [], requiredTools: [] }),
    async run(input, context) {
      const findings = context[findingsKey] ?? [];
      if (!findings.length) throw new Error("Cannot start rework without findings");
      await dependencies.rework({ ...input, attempt: Number(context[attemptKey]), findings });
      return null;
    },
  };
  const escalationAction: Action<AdversarialReviewOptions, typeof inputSchema, typeof actionContext> = {
    id: "adversarial-review-human-escalation", inputSchema, contextSchema: actionContext,
    describe: () => ({ title: "Escalate unresolved review findings", summary: "Hands remaining findings to the caller's human-review path.", description: "Review remains unapproved; escalation does not convert findings into approval.", resultSchema: { type: "null" }, effects: ["operation-dependent"], credentials: [], requiredTools: [] }),
    async run(input, context, runtime) {
      const findings = context[findingsKey] ?? [];
      if (!findings.length) throw new Error("Human escalation requires unresolved findings");
      if (!runtime) throw new Error("Human escalation requires workflow runtime context");
      await dependencies.escalate({ ...input, attempts: Number(context[attemptKey]), findings });
      runtime.workflowContext.metadata.set(approvedKey, false);
      runtime.workflowContext.metadata.set(escalationKey, true);
      return null;
    },
  };
  const approvedAction: Action<AdversarialReviewOptions, typeof inputSchema, typeof actionContext> = {
    id: "adversarial-review-approved", inputSchema, contextSchema: actionContext,
    describe: () => ({ title: "Accept reviewed changes", summary: "Records approval after all review categories are finding-free.", description: "Approval is limited to the stable source fingerprint recorded by the immediately preceding review.", resultSchema: { type: "null" }, effects: ["local-write"], credentials: [], requiredTools: [] }),
    async run(input, context, runtime) {
      if (!runtime) throw new Error("Review approval requires workflow runtime context");
      if ((context[findingsKey] ?? []).length !== 0) throw new Error("Cannot approve while review findings remain");
      const reviewedSource = context[sourceKey];
      if (!reviewedSource || await workingTreeFingerprint(input.repositoryPath) !== reviewedSource) throw new Error("Source changed after review; approval is stale");
      runtime.workflowContext.metadata.set(approvedKey, true);
      return null;
    },
  };
  const dispositionAction: Action<AdversarialReviewOptions, typeof inputSchema, typeof contextSchema> = {
    id: "adversarial-review-disposition", inputSchema, contextSchema,
    describe: () => ({ title: "Select review disposition", summary: "Routes unresolved findings through the bounded retry check.", description: "This routing node performs no external operation.", resultSchema: { type: "null" }, effects: ["read-only"], credentials: [], requiredTools: [] }),
    run: () => null,
  };
  return {
    name: "Bounded adversarial review",
    description: "Run architecture, security, and test reviews with structured findings, bounded rework, and explicit human escalation.",
    startStep: "Adversarial review",
    maxStepExecutions: maxAttempts * 3 + 2,
    initialMetadata: new Map<string, unknown>([[attemptKey, 0], [findingsKey, []], [historyKey, []], [approvedKey, false], [escalationKey, false]]),
    steps: [
      { name: "Adversarial review", description: "Run stable-source architecture, security, and test reviews.", action: createReviewAction(dependencies), next: { check: approvedCheck, onPass: "Approved", onFailure: "Review disposition" } },
      { name: "Review disposition", description: "Continue only while the finite review budget permits rework.", action: dispositionAction, next: { check: createDispositionCheck(maxAttempts), onPass: "Rework findings", onFailure: "Escalate to human" } },
      { name: "Rework findings", description: "Delegate the findings to the caller's implementation workflow, then review the changed source again.", action: reworkAction, next: "Adversarial review" },
      { name: "Approved", description: "Terminal state: all review categories returned no findings.", action: approvedAction },
      { name: "Escalate to human", description: "Terminal state: attempt budget exhausted with unresolved findings.", action: escalationAction },
    ],
  };
}
