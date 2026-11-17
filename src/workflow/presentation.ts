import type { AgentFailureKind } from "../integrations/process-diagnostics.js";
import { sanitizeDiagnosticText } from "../integrations/process-diagnostics.js";
import type {
	Workflow,
	WorkflowRunEvent,
	WorkflowRunStatus,
} from "./types.js";
import type { PersistedWorkflowRun } from "./run-store.js";

const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;


function safeDisplay(value: unknown, maxLength = 500): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return sanitizeDiagnosticText(value, maxLength) || undefined;
}

export function formatWorkflowProgress(previous: string | undefined, current: string, next: string): string {
  return `[workflow] Progress — Previous: ${safeDisplay(previous, 200) ?? "Start of workflow"} | Current: ${safeDisplay(current, 200) ?? "unknown"} | Next: ${safeDisplay(next, 300) ?? "unknown"}`;
}

export function formatWorkflowRunDetail(run: PersistedWorkflowRun): string {
  const metadata = run.metadata;
  const lines = [
    `Run ${safeDisplay(run.id, 100) ?? "unknown"}`,
    `Workflow: ${safeDisplay(run.workflowName, 200) ?? "unknown"}`,
    ...(typeof run.workflowDefinitionFingerprint === "string" ? [`Workflow definition: ${run.workflowDefinitionFingerprint}`] : []),
    `Status: ${run.status}`,
    ...(run.persistenceFailurePolicy ? [`Persistence failure policy: ${run.persistenceFailurePolicy}`] : []),
    `Started: ${safeDisplay(run.startedAt, 100) ?? "unknown"}`,
    ...(run.finishedAt ? [`Finished: ${safeDisplay(run.finishedAt, 100) ?? "unknown"}`] : []),
    ...(run.error ? [`Error: ${safeDisplay(run.error) ?? "unknown"}`] : []),
    "Steps:",
    ...(run.steps.length ? run.steps.map((step) => {
      const error = safeDisplay(step.error);
      return `  ${safeDisplay(step.name, 200) ?? "unknown"}#${step.attempt}: ${step.status}${error ? ` — ${error}` : ""}`;
    }) : ["  none"]),
  ];
  const beadId = safeDisplay(metadata.beadId, 100);
  const taskId = safeDisplay(metadata.taskTrackerId, 200);
  const taskProvider = safeDisplay(metadata.taskTrackerProvider, 100);
  const commitId = safeDisplay(metadata.commitId, 100);
  const findingIds = Array.isArray(metadata.findingBeadIds) ? metadata.findingBeadIds.map((id) => safeDisplay(id, 100)).filter((id): id is string => !!id) : [];
  if (beadId || taskId || commitId || findingIds.length) {
    lines.push("Recorded references:");
    if (beadId) lines.push(`  Bead: ${beadId}${metadata.beadClosed === true ? " (closed)" : ""}`);
    if (taskId) lines.push(`  Task tracker: ${taskProvider ?? "unknown"} · ${taskId}${metadata.taskTrackerClosed === true ? " (closed)" : ""}`);
    if (commitId) lines.push(`  Commit: ${commitId}`);
    if (findingIds.length) lines.push(`  Finding beads: ${findingIds.join(", ")}`);
  }
  if (Array.isArray(metadata.reviewOutcomes) && metadata.reviewOutcomes.length) {
    lines.push("Review outcomes:");
    for (const outcome of metadata.reviewOutcomes) {
      if (!outcome || typeof outcome !== "object") continue;
      const value = outcome as Record<string, unknown>;
      if ((value.scope !== "quality" && value.scope !== "request") || !Number.isInteger(value.attempt) ||
          (value.decision !== "approved" && value.decision !== "changes-required")) continue;
      const summary = safeDisplay(value.summary);
      lines.push(`  ${value.scope} review #${value.attempt}: ${value.decision}${summary ? ` — ${summary}` : ""}`);
    }
  }
  if (Array.isArray(metadata.projectValidationEvidence) && metadata.projectValidationEvidence.length) {
    lines.push("Project validation attempts:");
    for (const attempt of metadata.projectValidationEvidence) {
      if (!attempt || typeof attempt !== "object") continue;
      const value = attempt as Record<string, unknown>;
      if (!Number.isInteger(value.attempt) || !Array.isArray(value.checks)) continue;
      lines.push(`  Attempt ${value.attempt}${value.sourceStable === false ? " (source changed during checks)" : ""}`);
      for (const check of value.checks) {
        if (!check || typeof check !== "object") continue;
        const item = check as Record<string, unknown>;
        const tool = safeDisplay(item.tool, 40);
        if (!tool || typeof item.passed !== "boolean") continue;
        const summary = safeDisplay(item.summary);
        lines.push(`    ${tool}: ${item.passed ? "passed" : "failed"}${summary ? ` — ${summary}` : ""}`);
      }
    }
  }
  lines.push("Next steps (manual; no automatic resume or changes made):");
  if (run.status === "succeeded") {
    lines.push("  No recovery action is indicated; inspect the recorded references if needed.");
  } else if (run.workflowName === "Implement feature" && beadId) {
    lines.push(`  Inspect bead ${beadId} and the target repository state before retrying.`);
    if (commitId) {
      lines.push(`  Verify commit ${commitId} with git show --stat before any issue closure.`);
      if (metadata.beadClosed !== true) lines.push(`  If the commit is correct and bead ${beadId} remains open, close it manually.`);
    } else {
      lines.push("  Check git status and git log; a commit may have completed just before the run was interrupted.");
    }
  } else if (findingIds.length) {
    lines.push(`  Inspect the created finding beads (${findingIds.join(", ")}) before deciding whether to rerun the review.`);
  } else {
    lines.push("  Inspect the failed step and verify local or provider state before a manual retry.");
  }
  return lines.join("\n");
}

export type WorkflowStatusStepEvidence = Readonly<{
	stepName: string;
	attempt: number;
	status: "running" | "succeeded" | "skipped" | "failed" | "cancelled";
	detail?: string;
	failureKind?: AgentFailureKind;
	routedTo?: string;
}>;

type MutableWorkflowStatusStepEvidence = {
	stepName: string;
	attempt: number;
	status: "running" | "succeeded" | "skipped" | "failed" | "cancelled";
	detail?: string;
	failureKind?: AgentFailureKind;
	routedTo?: string;
};

export type WorkflowStatusBlocker = Readonly<{
	kind: "step-failed" | "workflow-failed" | "cancelled";
	stepName?: string;
	attempt?: number;
	message?: string;
	failureKind?: AgentFailureKind;
}>;

export type WorkflowStatusSuggestion =
	| "inspect-event-source"
	| "inspect-persisted-run"
	| "reconcile-external-effects"
	| "review-recorded-evidence";

export type WorkflowStatusProjection = Readonly<{
	runId?: string;
	workflowName?: string;
	status: WorkflowRunStatus | "unknown";
	statusAuthority: "event-stream-diagnostic";
	terminalEventObserved: boolean;
	currentStep?: Readonly<{ stepName: string; attempt?: number }>;
	nextStepPreview?: string;
	selectedNextStep?: string;
	steps: readonly WorkflowStatusStepEvidence[];
	blockers: readonly WorkflowStatusBlocker[];
	warnings: readonly string[];
	eventsObserved: number;
	nextPermittedActions: readonly [];
	suggestedActions: readonly WorkflowStatusSuggestion[];
}>;

const NO_PERMITTED_ACTIONS: readonly [] = Object.freeze([]);

function projectionSuggestions(
	status: WorkflowRunStatus | "unknown",
): readonly WorkflowStatusSuggestion[] {
	if (status === "succeeded") return ["review-recorded-evidence"];
	if (status === "failed" || status === "cancelled") {
		return ["inspect-persisted-run", "reconcile-external-effects"];
	}
	if (status === "running") return ["inspect-persisted-run"];
	return ["inspect-event-source"];
}

/** Projects one event stream into diagnostic state; events never grant mutation permission. */
export function projectWorkflowStatus(
	events: readonly WorkflowRunEvent[],
): WorkflowStatusProjection {
	if (!Array.isArray(events)) {
		throw new Error("Workflow status events must be an array");
	}
	if (events.length === 0) {
		return Object.freeze({
			status: "unknown",
			statusAuthority: "event-stream-diagnostic",
			terminalEventObserved: false,
			steps: Object.freeze([]),
			blockers: Object.freeze([]),
			warnings: Object.freeze([]),
			eventsObserved: 0,
			nextPermittedActions: NO_PERMITTED_ACTIONS,
			suggestedActions: Object.freeze(
				projectionSuggestions("unknown"),
			),
		});
	}

	const first = events[0] as WorkflowRunEvent;
	if (
		!first ||
		typeof first.runId !== "string" ||
		!first.runId.trim() ||
		typeof first.workflowName !== "string" ||
		!first.workflowName.trim()
	) {
		throw new Error("Workflow status events must identify one run");
	}

	let status: WorkflowRunStatus | "unknown" = "unknown";
	let terminalEventObserved = false;
	let currentStep: { stepName: string; attempt?: number } | undefined;
	let nextStepPreview: string | undefined;
	let selectedNextStep: string | undefined;
	const stepEvidence: MutableWorkflowStatusStepEvidence[] = [];
	const stepEvidenceByAttempt = new Map<
		string,
		MutableWorkflowStatusStepEvidence
	>();
	const blockers: WorkflowStatusBlocker[] = [];
	const warnings: string[] = [];

	const stepFor = (
		stepName: string,
		attempt: number,
	): MutableWorkflowStatusStepEvidence => {
		if (
			typeof stepName !== "string" ||
			!stepName.trim() ||
			!Number.isSafeInteger(attempt) ||
			attempt < 1
		) {
			throw new Error("Workflow status step evidence is invalid");
		}
		const key = JSON.stringify([stepName, attempt]);
		const existing = stepEvidenceByAttempt.get(key);
		if (existing) return existing;
		const evidence: MutableWorkflowStatusStepEvidence = {
			stepName: safeDisplay(stepName, 200) ?? "unknown",
			attempt,
			status: "running",
		};
		stepEvidenceByAttempt.set(key, evidence);
		stepEvidence.push(evidence);
		return evidence;
	};

	const setBlocker = (blocker: WorkflowStatusBlocker) => {
		blockers.splice(0, blockers.length, Object.freeze(blocker));
	};

	for (const event of events) {
		if (
			!event ||
			event.runId !== first.runId ||
			event.workflowName !== first.workflowName
		) {
			throw new Error("Workflow status events must belong to one run");
		}
		switch (event.type) {
			case "workflow.started":
				status = "running";
				break;
			case "workflow.progress":
				if (!terminalEventObserved) status = "running";
				currentStep = {
					stepName:
						safeDisplay(event.currentStepName, 200) ?? "unknown",
				};
				nextStepPreview =
					safeDisplay(event.next, 300) ?? "unknown";
				selectedNextStep = undefined;
				break;
			case "step.started": {
				if (!terminalEventObserved) status = "running";
				const step = stepFor(event.stepName, event.attempt);
				step.status = "running";
				currentStep = {
					stepName: step.stepName,
					attempt: step.attempt,
				};
				selectedNextStep = undefined;
				break;
			}
			case "step.skipped": {
				if (!terminalEventObserved) status = "running";
				const step = stepFor(event.stepName, event.attempt);
				step.status = "skipped";
				const detail = safeDisplay(event.reason);
				if (detail) step.detail = detail;
				break;
			}
			case "step.routed": {
				if (!terminalEventObserved) status = "running";
				const step = stepFor(event.stepName, event.attempt);
				const destination =
					safeDisplay(event.destination, 200) ?? "unknown";
				step.routedTo = destination;
				selectedNextStep = destination;
				break;
			}
			case "step.completed": {
				if (!terminalEventObserved) status = "running";
				const step = stepFor(event.stepName, event.attempt);
				step.status = event.status;
				if (
					currentStep?.stepName === step.stepName &&
					currentStep.attempt === step.attempt
				) {
					currentStep = undefined;
				}
				break;
			}
			case "step.failed": {
				status = "failed";
				const step = stepFor(event.stepName, event.attempt);
				step.status = "failed";
				const detail = safeDisplay(event.error);
				if (detail) step.detail = detail;
				if (event.failureKind) step.failureKind = event.failureKind;
				setBlocker({
					kind: "step-failed",
					stepName: step.stepName,
					attempt: step.attempt,
					...(detail ? { message: detail } : {}),
					...(event.failureKind ?
						{ failureKind: event.failureKind } :
						{}),
				});
				break;
			}
			case "step.cancelled": {
				status = "cancelled";
				const step = stepFor(event.stepName, event.attempt);
				step.status = "cancelled";
				const detail = safeDisplay(event.error);
				if (detail) step.detail = detail;
				setBlocker({
					kind: "cancelled",
					stepName: step.stepName,
					attempt: step.attempt,
					...(detail ? { message: detail } : {}),
				});
				break;
			}
			case "workflow.succeeded":
				status = "succeeded";
				terminalEventObserved = true;
				currentStep = undefined;
				nextStepPreview = undefined;
				selectedNextStep = undefined;
				break;
			case "workflow.failed": {
				status = "failed";
				terminalEventObserved = true;
				currentStep = undefined;
				nextStepPreview = undefined;
				selectedNextStep = undefined;
				if (blockers.length === 0) {
					const message = safeDisplay(event.error);
					setBlocker({
						kind: "workflow-failed",
						...(message ? { message } : {}),
					});
				}
				break;
			}
			case "workflow.cancelled": {
				status = "cancelled";
				terminalEventObserved = true;
				currentStep = undefined;
				nextStepPreview = undefined;
				selectedNextStep = undefined;
				if (blockers.length === 0) {
					const message = safeDisplay(event.error);
					setBlocker({
						kind: "cancelled",
						...(message ? { message } : {}),
					});
				}
				break;
			}
			case "persistence.warning": {
				const warning = safeDisplay(event.error);
				if (warning) warnings.push(warning);
				break;
			}
			default:
				throw new Error("Unsupported workflow status event");
		}
	}

	const suggestions = projectionSuggestions(status);
	return Object.freeze({
		runId: safeDisplay(first.runId, 100) ?? "unknown",
		workflowName: safeDisplay(first.workflowName, 200) ?? "unknown",
		status,
		statusAuthority: "event-stream-diagnostic",
		terminalEventObserved,
		...(currentStep ? { currentStep: Object.freeze(currentStep) } : {}),
		...(nextStepPreview ? { nextStepPreview } : {}),
		...(selectedNextStep ? { selectedNextStep } : {}),
		steps: Object.freeze(
			stepEvidence.map((step) => Object.freeze(step)),
		),
		blockers: Object.freeze([...blockers]),
		warnings: Object.freeze(warnings),
		eventsObserved: events.length,
		nextPermittedActions: NO_PERMITTED_ACTIONS,
		suggestedActions: Object.freeze([...suggestions]),
	});
}

export function formatWorkflowGraph<T extends object>(workflow: Workflow<T>): string {
  const steps = workflow.steps.map((step, index) => {
    const route = !step.next
      ? "\n   End of workflow"
      : typeof step.next === "string"
        ? `\n   Next: ${step.next}`
        : `\n   If ${step.next.check.describe().title} passes: ${step.next.onPass}; otherwise: ${step.next.onFailure}`;
    return `${index + 1}. ${bold(step.name)}\n   ${step.description}${route}`;
  });
  return `${bold(workflow.name)}\n${workflow.description}\n\nSteps\n${steps.join("\n")}`;
}
