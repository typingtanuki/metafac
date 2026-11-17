import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
	AgentFailureError,
	type AgentFailureKind,
} from "../src/integrations/process-diagnostics.js";
import { runWorkflow } from "../src/workflow/runner.js";
import type {
	Action,
	Check,
	Workflow,
	WorkflowActionRuntime,
	WorkflowContext,
	WorkflowRunEvent,
} from "../src/workflow/types.js";

const emptySchema = z.object({});
function action(
	id: string,
	run: (runtime?: WorkflowActionRuntime) => void | Promise<void>,
): Action<object, typeof emptySchema, typeof emptySchema> {
	return {
		id,
		inputSchema: emptySchema,
		contextSchema: emptySchema,
		describe: () => ({
			title: id,
			summary: id,
			description: id,
			resultSchema: { type: "null" },
			effects: [],
			credentials: [],
			requiredTools: [],
		}),
		async run(_input, _context, runtime) {
			await run(runtime);
			return null;
		},
	};
}
function check(
	id: string,
	evaluate: () => true | string,
	title = id,
): Check<object, typeof emptySchema, typeof emptySchema> {
	return {
		id,
		inputSchema: emptySchema,
		contextSchema: emptySchema,
		describe: () => ({
			title,
			summary: title,
			description: title,
			resultSchema: {
				anyOf: [{ const: true }, { type: "string", minLength: 1 }],
			},
			effects: [],
			credentials: [],
			requiredTools: [],
		}),
		evaluate,
	};
}
async function capture(workflow: Workflow<object>): Promise<string[]> {
	const output: string[] = [];
	const log = console.log;
	const error = console.error;
	console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
	console.error = (...args: unknown[]) =>
		output.push(args.map(String).join(" "));
	try {
		await runWorkflow(workflow);
	} finally {
		console.log = log;
		console.error = error;
	}
	return output;
}
const progress = (output: string[]) =>
	output.filter((line) => line.includes("Progress"));

test("linear execution shows boundary names and advances the header", async () => {
	const output = progress(
		await capture({
			name: "Linear progress",
			description: "Two steps.",
			startStep: "First",
			steps: [
				{
					name: "First",
					description: "First step.",
					action: action("first", () => {}),
					next: "Last",
				},
				{
					name: "Last",
					description: "Last step.",
					action: action("last", () => {}),
				},
			],
		}),
	);
	assert.deepEqual(output, [
		"[workflow] Progress — Previous: Start of workflow | Current: First | Next: Last",
		"[workflow] Progress — Previous: First | Current: Last | Next: End of workflow",
		"[workflow] Progress — Previous: First | Current: Last | Next: Workflow completed",
	]);
	assert.ok(!output.some((line) => line.includes(String.fromCharCode(0x1b))));
});

test("conditional transition previews both branches and the next header follows the chosen branch", async () => {
	const workflow = (pass: boolean): Workflow<object> => ({
		name: "Branch progress",
		description: "Selects one branch.",
		startStep: "Check",
		steps: [
			{
				name: "Check",
				description: "Branches.",
				action: action("check", () => {}),
				next: {
					check: check(
						"decision",
						() => (pass ? true : "not approved"),
						"Decision",
					),
					onPass: "Passed",
					onFailure: "Rejected",
				},
			},
			{
				name: "Passed",
				description: "Pass path.",
				action: action("passed", () => {}),
			},
			{
				name: "Rejected",
				description: "Failure path.",
				action: action("rejected", () => {}),
			},
		],
	});
	const passed = progress(await capture(workflow(true)));
	assert.match(
		passed[0]!,
		/Next: If Decision passes: Passed; otherwise: Rejected/,
	);
	assert.match(
		passed[1]!,
		/Previous: Check \| Current: Passed \| Next: End of workflow/,
	);
	const rejected = progress(await capture(workflow(false)));
	assert.match(
		rejected[1]!,
		/Previous: Check \| Current: Rejected \| Next: End of workflow/,
	);
});

test("retry and skipped-step headers reflect actual execution order and attempts", async () => {
	let reviews = 0;
	const retryWorkflow: Workflow<object> = {
		name: "Retry progress",
		description: "Routes one failed review back to development.",
		startStep: "Develop",
		steps: [
			{
				name: "Develop",
				description: "Implementation.",
				action: action("develop", () => {}),
				next: "Review",
			},
			{
				name: "Review",
				description: "First attempt fails.",
				action: action("review", () => {
					reviews++;
				}),
				next: {
					check: check(
						"review-decision",
						() => (reviews > 1 ? true : "retry"),
						"Review decision",
					),
					onPass: "Done",
					onFailure: "Develop",
				},
			},
			{
				name: "Done",
				description: "Completes.",
				action: action("done", () => {}),
			},
		],
	};
	const retryHeaders = progress(await capture(retryWorkflow));
	assert.ok(
		retryHeaders.some((line) =>
			line.includes(
				"Previous: Review | Current: Develop (attempt 2) | Next: Review",
			),
		),
	);
	assert.ok(
		retryHeaders.some((line) =>
			line.includes(
				"Previous: Develop | Current: Review (attempt 2) | Next: If Review decision passes: Done; otherwise: Develop",
			),
		),
	);

	const skipWorkflow: Workflow<object> = {
		name: "Skip progress",
		description: "Skips an optional step.",
		startStep: "Optional",
		steps: [
			{
				name: "Optional",
				description: "Skipped.",
				preExecutionSwitch: check("skip", () => "Not needed."),
				action: action("must-skip", () => assert.fail("skipped action ran")),
				next: "Next",
			},
			{
				name: "Next",
				description: "Continues.",
				action: action("next", () => {}),
			},
		],
	};
	const skipHeaders = progress(await capture(skipWorkflow));
	assert.match(
		skipHeaders[0]!,
		/Previous: Start of workflow \| Current: Optional \| Next: Next/,
	);
	assert.match(
		skipHeaders[1]!,
		/Previous: Optional \| Current: Next \| Next: End of workflow/,
	);
});

test("failed terminal steps update the header with no next step", async () => {
	const output: string[] = [];
	const log = console.log;
	const error = console.error;
	console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
	console.error = (...args: unknown[]) =>
		output.push(args.map(String).join(" "));
	try {
		await assert.rejects(
			runWorkflow({
				name: "Failure progress",
				description: "Fails in its only step.",
				startStep: "Stop",
				steps: [
					{
						name: "Stop",
						description: "Throws.",
						action: action("stop", () => {
							throw new Error("stop");
						}),
					},
				],
			}),
			/stop/,
		);
	} finally {
		console.log = log;
		console.error = error;
	}
	assert.ok(
		progress(output).some((line) =>
			line.includes(
				"Previous: Start of workflow | Current: Stop | Next: End of workflow",
			),
		),
	);
	assert.ok(
		progress(output).some((line) =>
			line.includes(
				"Previous: Start of workflow | Current: Stop | Next: Workflow failed",
			),
		),
	);
});
test("structured runner events preserve execution order for skips, routing, and completion", async () => {
	const events: WorkflowRunEvent[] = [];
	const workflow: Workflow<object> = {
		name: "Structured events",
		description: "Reports its runtime state without console parsing.",
		startStep: "Optional",
		steps: [
			{
				name: "Optional",
				description: "Skips but still routes.",
				preExecutionSwitch: check("skip", () => "Not needed."),
				action: action("must-not-run", () => assert.fail("skipped action ran")),
				next: {
					check: check("route", () => true),
					onPass: "Finish",
					onFailure: "Finish",
				},
			},
			{
				name: "Finish",
				description: "Completes.",
				action: action("finish", () => {}),
			},
		],
	};

	await runWorkflow(
		workflow,
		{},
		{ output: "silent", onEvent: (event) => events.push(event) },
	);
	assert.deepEqual(
		events.map(({ type }) => type),
		[
			"workflow.started",
			"workflow.progress",
			"step.started",
			"step.skipped",
			"step.routed",
			"step.completed",
			"workflow.progress",
			"step.started",
			"step.completed",
			"workflow.progress",
			"workflow.succeeded",
		],
	);
	const skipped = events.find((event) => event.type === "step.skipped");
	assert.ok(skipped?.type === "step.skipped");
	if (skipped?.type === "step.skipped")
		assert.equal(skipped.reason, "Not needed.");
});

test("structured runner failure events include step and workflow error details", async () => {
	const events: WorkflowRunEvent[] = [];
	await assert.rejects(
		runWorkflow(
			{
				name: "Structured failure",
				description: "Reports the failing action.",
				startStep: "Fail",
				steps: [
					{
						name: "Fail",
						description: "Throws.",
						action: action("fail", () => {
							throw new Error("provider unavailable");
						}),
					},
				],
			},
			{},
			{ output: "silent", onEvent: (event) => events.push(event) },
		),
		/provider unavailable/,
	);

	const stepFailure = events.find((event) => event.type === "step.failed");
	assert.deepEqual(
		stepFailure && stepFailure.type === "step.failed"
			? { stepName: stepFailure.stepName, error: stepFailure.error }
			: undefined,
		{ stepName: "Fail", error: "provider unavailable" },
	);
	assert.equal(
		stepFailure?.type === "step.failed" ? stepFailure.failureKind : undefined,
		undefined,
	);
	const workflowFailure = events.find(
		(event) => event.type === "workflow.failed",
	);
	assert.ok(
		workflowFailure?.type === "workflow.failed" &&
			workflowFailure.error.includes('failed at step "Fail"'),
	);
});

test("structured failure events expose typed agent failure kinds and preserve summaries", async () => {
	const kinds: AgentFailureKind[] = [
		"test-failure",
		"tool-not-found",
		"timeout",
		"malformed-output",
		"authorization-denied",
	];
	for (const failureKind of kinds) {
		let failedContext: WorkflowContext | undefined;
		const events: WorkflowRunEvent[] = [];
		await assert.rejects(
			runWorkflow(
				{
					name: "Typed failure",
					description: "Preserves diagnostic classification.",
					startStep: "Fail",
					steps: [
						{
							name: "Fail",
							description: "Throws a classified diagnostic.",
							action: action("fail", (runtime) => {
								failedContext = runtime?.workflowContext;
								throw new AgentFailureError(
									failureKind,
									"bounded details; Full output: /tmp/run.log (4 lines)",
								);
							}),
						},
					],
				},
				{},
				{ output: "silent", onEvent: (event) => events.push(event) },
			),
			/bounded details/u,
		);

		const failure = events.find((event) => event.type === "step.failed");
		assert.ok(failure?.type === "step.failed");
		assert.equal(failure.failureKind, failureKind);
		assert.match(failure.error, /Full output: \/tmp\/run\.log \(4 lines\)/u);
		assert.equal(failedContext?.steps[0]?.failureKind, failureKind);
	}
});

test("a pre-aborted signal cancels before any step starts", async () => {
	const controller = new AbortController();
	controller.abort();
	const events: WorkflowRunEvent[] = [];
	let actionRuns = 0;
	const workflow: Workflow<object> = {
		name: "Pre-cancelled",
		description: "Must not start a step.",
		startStep: "Start",
		steps: [
			{
				name: "Start",
				description: "Must not run.",
				action: action("action", () => {
					actionRuns++;
				}),
			},
		],
	};
	await assert.rejects(
		runWorkflow(
			workflow,
			{},
			{
				output: "silent",
				signal: controller.signal,
				onEvent: (event) => events.push(event),
			},
		),
		(error) => error instanceof Error && error.name === "AbortError",
	);
	assert.equal(actionRuns, 0);
	assert.ok(!events.some((event) => event.type === "step.started"));
	assert.ok(events.some((event) => event.type === "workflow.cancelled"));
});

test("cancellation during a non-interruptible action waits for it and prevents later steps", async () => {
	const controller = new AbortController();
	const events: WorkflowRunEvent[] = [];
	let resolveAction!: () => void;
	let startAction!: () => void;
	const actionPromise = new Promise<void>((resolve) => {
		resolveAction = resolve;
	});
	const started = new Promise<void>((resolve) => {
		startAction = resolve;
	});
	let nextStepRuns = 0;
	const workflow: Workflow<object> = {
		name: "In-flight cancellation",
		description: "Waits for the active action before stopping the graph.",
		startStep: "Slow action",
		steps: [
			{
				name: "Slow action",
				description: "Cannot be interrupted.",
				action: action("wait", (runtime) => {
					assert.equal(runtime?.signal, controller.signal);
					startAction();
					return actionPromise;
				}),
				next: "Must not run",
			},
			{
				name: "Must not run",
				description: "Cancellation prevents this action.",
				action: action("next", () => {
					nextStepRuns++;
				}),
			},
		],
	};
	const execution = runWorkflow(
		workflow,
		{},
		{
			output: "silent",
			signal: controller.signal,
			onEvent: (event) => events.push(event),
		},
	);
	await started;
	controller.abort();
	resolveAction();
	await assert.rejects(
		execution,
		(error) => error instanceof Error && error.name === "AbortError",
	);
	assert.equal(nextStepRuns, 0);
	assert.ok(
		events.some(
			(event) =>
				event.type === "step.cancelled" && event.stepName === "Slow action",
		),
	);
	assert.ok(events.some((event) => event.type === "workflow.cancelled"));
});
