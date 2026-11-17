import assert from "node:assert/strict";
import { test } from "node:test";
import { projectWorkflowStatus } from "../src/workflow/presentation.js";
import type { WorkflowRunEvent } from "../src/workflow/types.js";

const runId = "run-1";
const workflowName = "Deploy";
const event = <T extends WorkflowRunEvent["type"]>(
	type: T,
	fields: Omit<Extract<WorkflowRunEvent, { type: T }>, "type" | "runId" | "workflowName"> = {} as Omit<
		Extract<WorkflowRunEvent, { type: T }>,
		"type" | "runId" | "workflowName"
	>,
): Extract<WorkflowRunEvent, { type: T }> => ({
	type,
	runId,
	workflowName,
	...fields,
}) as Extract<WorkflowRunEvent, { type: T }>;

test("projects successful execution, skips, selected routes, and terminal evidence", () => {
	const projection = projectWorkflowStatus([
		event("workflow.started", {}),
		event("workflow.progress", {
			currentStepName: "Optional",
			next: "Finish or Stop",
		}),
		event("step.started", { stepName: "Optional", attempt: 1 }),
		event("step.skipped", {
			stepName: "Optional",
			attempt: 1,
			reason: "Not needed",
		}),
		event("step.routed", {
			stepName: "Optional",
			attempt: 1,
			destination: "Finish",
		}),
		event("step.completed", {
			stepName: "Optional",
			attempt: 1,
			status: "skipped",
		}),
		event("workflow.progress", {
			currentStepName: "Finish",
			next: "End of workflow",
		}),
		event("step.started", { stepName: "Finish", attempt: 1 }),
		event("step.completed", {
			stepName: "Finish",
			attempt: 1,
			status: "succeeded",
		}),
		event("workflow.succeeded", {}),
	]);

	assert.equal(projection.status, "succeeded");
	assert.equal(projection.statusAuthority, "event-stream-diagnostic");
	assert.equal(projection.terminalEventObserved, true);
	assert.equal(projection.currentStep, undefined);
	assert.equal(projection.nextStepPreview, undefined);
	assert.equal(projection.selectedNextStep, undefined);
	assert.deepEqual(projection.steps, [
		{
			stepName: "Optional",
			attempt: 1,
			status: "skipped",
			detail: "Not needed",
			routedTo: "Finish",
		},
		{ stepName: "Finish", attempt: 1, status: "succeeded" },
	]);
	assert.deepEqual(projection.nextPermittedActions, []);
	assert.deepEqual(projection.suggestedActions, ["review-recorded-evidence"]);
});

test("distinguishes an actual route from a progress preview in a running stream", () => {
	const projection = projectWorkflowStatus([
		event("workflow.started", {}),
		event("workflow.progress", {
			currentStepName: "Test",
			next: "Publish or Stop",
		}),
		event("step.started", { stepName: "Test", attempt: 2 }),
	]);

	assert.equal(projection.status, "running");
	assert.equal(projection.terminalEventObserved, false);
	assert.deepEqual(projection.currentStep, { stepName: "Test", attempt: 2 });
	assert.equal(projection.nextStepPreview, "Publish or Stop");
	assert.equal(projection.selectedNextStep, undefined);
	assert.deepEqual(projection.steps, [
		{ stepName: "Test", attempt: 2, status: "running" },
	]);
	assert.deepEqual(projection.nextPermittedActions, []);
	assert.deepEqual(projection.suggestedActions, ["inspect-persisted-run"]);
});

test("reports a failed step as a blocker without treating suggestions as permissions", () => {
	const projection = projectWorkflowStatus([
		event("workflow.started", {}),
		event("step.started", { stepName: "Deploy", attempt: 1 }),
		event("step.failed", {
			stepName: "Deploy",
			attempt: 1,
			error: "provider unavailable",
			failureKind: "timeout",
		}),
		event("workflow.failed", {
			error: 'Workflow "Deploy" failed at step "Deploy"',
		}),
	]);

	assert.equal(projection.status, "failed");
	assert.equal(projection.terminalEventObserved, true);
	assert.deepEqual(projection.blockers, [
		{
			kind: "step-failed",
			stepName: "Deploy",
			attempt: 1,
			message: "provider unavailable",
			failureKind: "timeout",
		},
	]);
	assert.equal(projection.steps[0]?.status, "failed");
	assert.deepEqual(projection.nextPermittedActions, []);
	assert.deepEqual(projection.suggestedActions, [
		"inspect-persisted-run",
		"reconcile-external-effects",
	]);
});

test("keeps persistence warnings separate from the observed workflow status", () => {
	const projection = projectWorkflowStatus([
		event("workflow.started", {}),
		event("persistence.warning", {
			error: "run snapshot could not be stored",
		}),
	]);

	assert.equal(projection.status, "running");
	assert.equal(projection.terminalEventObserved, false);
	assert.deepEqual(projection.warnings, ["run snapshot could not be stored"]);
	assert.deepEqual(projection.blockers, []);
});

test("empty event streams are unknown and mixed run identities are rejected", () => {
	const empty = projectWorkflowStatus([]);
	assert.equal(empty.status, "unknown");
	assert.equal(empty.terminalEventObserved, false);
	assert.equal(empty.runId, undefined);
	assert.deepEqual(empty.nextPermittedActions, []);

	assert.throws(
		() =>
			projectWorkflowStatus([
				event("workflow.started", {}),
				{
					type: "workflow.succeeded",
					runId: "run-2",
					workflowName,
				},
			]),
		/one run/u,
	);
});
