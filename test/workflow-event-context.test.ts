import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { runWorkflow } from "../src/workflow/runner.js";
import type {
	Workflow,
	WorkflowRunEvent,
	WorkflowRunEventContext,
} from "../src/workflow/types.js";
import { createTestAction } from "./workflow-contract-helpers.js";

const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
const runsDirectory = await mkdtemp(join(tmpdir(), "factory-event-context-"));
process.env.SOFTWARE_FACTORY_RUNS_DIR = runsDirectory;
after(async () => {
	if (previousRunsDirectory === undefined) {
		delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
	} else {
		process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
	}
	await rm(runsDirectory, { recursive: true, force: true });
});

const workflow: Workflow<object> = {
	name: "Event context",
	description: "Emits a short run for event-context tests.",
	startStep: "Run",
	steps: [
		{
			name: "Run",
			description: "Completes one action.",
			action: createTestAction("run"),
		},
	],
};

test("snapshots optional run context on each event without persisting it", async () => {
	const sourceContext = {
		correlationId: "trace-123",
		origin: "ci",
		toolVersions: { gradle: "8.14", kotlin: "2.2" },
		authorizationDecisions: [
			{
				operation: "deploy staging",
				decision: "allow",
				referenceId: "approval-9",
			},
		],
		artifactIds: ["sha256:abc123"],
		redactedFields: ["authorization.token"],
		redactionPolicy: "ci-log-v1",
	} satisfies WorkflowRunEventContext;
	const events: WorkflowRunEvent[] = [];
	const result = await runWorkflow(workflow, {}, {
		output: "silent",
		eventContext: sourceContext,
		onEvent: (event) => events.push(event),
	});

	assert.ok(events.length > 0);
	const eventContext = events[0]?.eventContext;
	assert.ok(eventContext);
	assert.ok(events.every((event) => event.eventContext === eventContext));
	assert.deepEqual(eventContext, sourceContext);
	assert.ok(Object.isFrozen(eventContext));
	assert.ok(Object.isFrozen(eventContext.toolVersions));
	assert.ok(Object.isFrozen(eventContext.authorizationDecisions));
	assert.ok(Object.isFrozen(eventContext.authorizationDecisions?.[0]));
	assert.ok(Object.isFrozen(eventContext.artifactIds));
	assert.ok(Object.isFrozen(events[0]));

	sourceContext.toolVersions.gradle = "mutated after invocation";
	sourceContext.authorizationDecisions[0]!.referenceId = "mutated";
	assert.equal(eventContext.toolVersions?.gradle, "8.14");
	assert.equal(
		eventContext.authorizationDecisions?.[0]?.referenceId,
		"approval-9",
	);

	const persisted = JSON.parse(
		await readFile(join(runsDirectory, `${result.id}.json`), "utf8"),
	) as Record<string, unknown>;
	assert.ok(!JSON.stringify(persisted).includes("trace-123"));
	assert.ok(!("eventContext" in persisted));
});

test("invalid event context fails before emitting workflow events", async () => {
	const events: WorkflowRunEvent[] = [];
	const invalidContext = {
		authorizationDecisions: [
			{ operation: "deploy", decision: "approve" },
		],
	} as unknown as WorkflowRunEventContext;

	await assert.rejects(
		runWorkflow(workflow, {}, {
			output: "silent",
			eventContext: invalidContext,
			onEvent: (event) => events.push(event),
		}),
		/Workflow event context authorization decision is invalid/u,
	);
	assert.deepEqual(events, []);
});

test("runs without event context keep events unannotated", async () => {
	const events: WorkflowRunEvent[] = [];
	await runWorkflow(workflow, {}, {
		output: "silent",
		onEvent: (event) => events.push(event),
	});

	assert.ok(events.length > 0);
	assert.ok(events.every((event) => event.eventContext === undefined));
});
