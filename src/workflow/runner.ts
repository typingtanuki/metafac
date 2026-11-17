import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { AgentFailureError } from "../integrations/process-diagnostics.js";
import {
	pluginSchemaToJsonSchema,
	validateZodPluginValue,
} from "../plugins/schema.js";
import { workflowDefinitionFingerprint } from "./definition-fingerprint.js";
import { WORKFLOW_DEFINITION_FINGERPRINT } from "./metadata.js";
import { formatWorkflowProgress } from "./presentation.js";
import { persistWorkflowRun } from "./run-store.js";
import type {
	Check,
	Step,
	StepRunRecord,
	Transition,
	Workflow,
	WorkflowContext,
	WorkflowRunEvent,
	WorkflowRunOptions,
	WorkflowRunEventContext,
} from "./types.js";

function renderWorkflowEvent(event: WorkflowRunEvent): void {
	switch (event.type) {
		case "workflow.progress":
			console.log(
				formatWorkflowProgress(
					event.previousStepName,
					event.currentStepName,
					event.next,
				),
			);
			break;
		case "step.started":
			console.log(`[workflow] ${event.stepName}: started`);
			break;
		case "step.skipped":
			console.log(`[workflow] ${event.stepName}: skipped (${event.reason})`);
			break;
		case "step.routed":
			console.log(
				`[workflow] ${event.stepName}: routed to ${event.destination}`,
			);
			break;
		case "step.completed":
			console.log(`[workflow] ${event.stepName}: completed`);
			break;
		case "step.failed":
			console.error(`[workflow] ${event.stepName}: failed (${event.error})`);
			break;
		case "workflow.succeeded":
			console.log(`[workflow] Run ${event.runId}: succeeded`);
			break;
		case "workflow.failed":
			console.log(`[workflow] Run ${event.runId}: failed`);
			break;
		case "workflow.cancelled":
			console.log(`[workflow] Run ${event.runId}: cancelled`);
			break;
		case "persistence.warning":
			console.warn(
				`[workflow] Could not persist run ${event.runId}: ${event.error}`,
			);
			break;
		case "step.cancelled":
		case "workflow.started":
			break;
	}
}

type CheckMode = "gate" | "switch" | "transition";

function throwIfCancelled(signal?: AbortSignal): void {
	if (!signal?.aborted) return;
	const error = new Error("Workflow was cancelled.", { cause: signal.reason });
	error.name = "AbortError";
	throw error;
}

function metadataValues(context: WorkflowContext): Record<string, unknown> {
	return Object.fromEntries(context.metadata);
}

const MAX_EVENT_CONTEXT_ITEMS = 20;
const MAX_EVENT_CONTEXT_TEXT_LENGTH = 200;

function snapshotWorkflowRunEventContext(
	eventContext: WorkflowRunEventContext | undefined,
): WorkflowRunEventContext | undefined {
	if (eventContext === undefined) return undefined;
	if (
		!eventContext ||
		typeof eventContext !== "object" ||
		Array.isArray(eventContext)
	) {
		throw new Error("Workflow event context must be an object");
	}

	const text = (value: unknown, label: string): string => {
		if (
			typeof value !== "string" ||
			!value.trim() ||
			value.length > MAX_EVENT_CONTEXT_TEXT_LENGTH
		) {
			throw new Error(`Workflow event context ${label} is invalid`);
		}
		return value;
	};
	const textList = (
		value: unknown,
		label: string,
	): readonly string[] | undefined => {
		if (value === undefined) return undefined;
		if (
			!Array.isArray(value) ||
			value.length > MAX_EVENT_CONTEXT_ITEMS
		) {
			throw new Error(`Workflow event context ${label} is invalid`);
		}
		return Object.freeze(value.map((item) => text(item, label)));
	};

	let toolVersions: Readonly<Record<string, string>> | undefined;
	if (eventContext.toolVersions !== undefined) {
		if (
			!eventContext.toolVersions ||
			typeof eventContext.toolVersions !== "object" ||
			Array.isArray(eventContext.toolVersions)
		) {
			throw new Error("Workflow event context toolVersions is invalid");
		}
		const entries = Object.entries(eventContext.toolVersions);
		if (entries.length > MAX_EVENT_CONTEXT_ITEMS) {
			throw new Error("Workflow event context toolVersions is invalid");
		}
		toolVersions = Object.freeze(
			Object.fromEntries(
				entries.map(([tool, version]) => [
					text(tool, "toolVersions key"),
					text(version, "toolVersions value"),
				]),
			),
		);
	}

	let authorizationDecisions:
		| WorkflowRunEventContext["authorizationDecisions"]
		| undefined;
	if (eventContext.authorizationDecisions !== undefined) {
		if (
			!Array.isArray(eventContext.authorizationDecisions) ||
			eventContext.authorizationDecisions.length >
				MAX_EVENT_CONTEXT_ITEMS
		) {
			throw new Error(
				"Workflow event context authorizationDecisions is invalid",
			);
		}
		authorizationDecisions = Object.freeze(
			eventContext.authorizationDecisions.map((decision) => {
				if (!decision || typeof decision !== "object") {
					throw new Error(
						"Workflow event context authorization decision is invalid",
					);
				}
				if (
					decision.decision !== "allow" &&
					decision.decision !== "deny" &&
					decision.decision !== "unknown"
				) {
					throw new Error(
						"Workflow event context authorization decision is invalid",
					);
				}
				return Object.freeze({
					operation: text(
						decision.operation,
						"authorization operation",
					),
					decision: decision.decision,
					...(decision.referenceId !== undefined
						? {
								referenceId: text(
									decision.referenceId,
									"authorization referenceId",
								),
							}
						: {}),
				});
			}),
		);
	}

	const correlationId =
		eventContext.correlationId === undefined
			? undefined
			: text(eventContext.correlationId, "correlationId");
	const origin =
		eventContext.origin === undefined
			? undefined
			: text(eventContext.origin, "origin");
	const artifactIds = textList(eventContext.artifactIds, "artifactIds");
	const redactedFields = textList(
		eventContext.redactedFields,
		"redactedFields",
	);
	const redactionPolicy =
		eventContext.redactionPolicy === undefined
			? undefined
			: text(eventContext.redactionPolicy, "redactionPolicy");

	return Object.freeze({
		...(correlationId ? { correlationId } : {}),
		...(origin ? { origin } : {}),
		...(toolVersions ? { toolVersions } : {}),
		...(authorizationDecisions
			? { authorizationDecisions }
			: {}),
		...(artifactIds ? { artifactIds } : {}),
		...(redactedFields ? { redactedFields } : {}),
		...(redactionPolicy ? { redactionPolicy } : {}),
	});
}

function validateOperationSchema(
	schema: ZodType,
	value: unknown,
	kind: "input" | "context",
	title: string,
): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(
			`${kind === "input" ? "Input" : "Context"} for "${title}" must be an object`,
		);
	}
	const jsonSchema = pluginSchemaToJsonSchema(
		schema,
		`${kind} schema for "${title}"`,
	);
	const properties =
		jsonSchema && typeof jsonSchema === "object"
			? (jsonSchema as { properties?: unknown }).properties
			: undefined;
	if (
		!properties ||
		typeof properties !== "object" ||
		Array.isArray(properties)
	) {
		throw new Error(
			`${kind === "input" ? "Input" : "Context"} schema for "${title}" must describe an object`,
		);
	}
	const source = value as Record<string, unknown>;
	const declared = Object.keys(properties as Record<string, unknown>);
	const projected = Object.fromEntries(
		declared
			.filter((key) => Object.hasOwn(source, key))
			.map((key) => [key, source[key]]),
	);
	const issues = validateZodPluginValue(schema, projected, kind);
	if (!issues.length) return projected;
	throw new Error(
		`${kind === "input" ? "Input" : "Context"} for "${title}" does not match its Zod schema: ${issues.join("; ")}`,
	);
}

async function runCheck(
	check: Check<any, any, any>,
	input: unknown,
	context: WorkflowContext,
	mode: CheckMode,
	signal?: AbortSignal,
): Promise<true | string> {
	throwIfCancelled(signal);
	const title = check.describe().title;
	const values = validateOperationSchema(
		check.contextSchema,
		metadataValues(context),
		"context",
		title,
	);
	const operationInput = validateOperationSchema(
		check.inputSchema,
		input,
		"input",
		title,
	);
	const result = await check.evaluate(operationInput, values);
	throwIfCancelled(signal);
	if (result !== true && (typeof result !== "string" || !result.trim())) {
		throw new Error(
			`Check "${title}" must return true or a non-empty explanation`,
		);
	}
	if (typeof result === "string" && mode === "gate") {
		throw new Error(`Gate "${title}" failed: ${result}`);
	}
	return result;
}

function transitionTargets<T extends object>(
	transition?: Transition<T>,
): string[] {
	if (!transition) return [];
	return typeof transition === "string"
		? [transition]
		: [transition.onPass, transition.onFailure];
}

export function validateWorkflow<T extends object>(
	workflow: Workflow<T>,
): void {
	if (!workflow.name.trim() || !workflow.description.trim())
		throw new Error("Workflow needs a name and description");
	if (!workflow.steps.length)
		throw new Error(`Workflow "${workflow.name}" has no steps`);
	if (
		!Number.isInteger(workflow.maxStepExecutions ?? 100) ||
		(workflow.maxStepExecutions ?? 100) < 1
	) {
		throw new Error("Workflow maxStepExecutions must be a positive integer");
	}

	const names = new Set<string>();
	for (const step of workflow.steps) {
		if (!step.name.trim() || !step.description.trim())
			throw new Error("Every step needs a name and description");
		if (names.has(step.name))
			throw new Error(`Duplicate step name: ${step.name}`);
		names.add(step.name);
		if (
			![
				step.preExecutionGate,
				step.preExecutionSwitch,
				step.action,
				step.postExecutionGate,
			].some(Boolean)
		) {
			throw new Error(
				`Step "${step.name}" must define at least one gate, switch, or action`,
			);
		}
	}
	if (!names.has(workflow.startStep))
		throw new Error(`Unknown workflow start step "${workflow.startStep}"`);
	for (const step of workflow.steps) {
		for (const target of transitionTargets(step.next)) {
			if (!names.has(target))
				throw new Error(
					`Step "${step.name}" routes to unknown step "${target}"`,
				);
		}
	}

	const steps = new Map(workflow.steps.map((step) => [step.name, step]));
	const reachable = new Set<string>();
	const pending = [workflow.startStep];
	while (pending.length) {
		const name = pending.pop()!;
		if (reachable.has(name)) continue;
		reachable.add(name);
		pending.push(...transitionTargets(steps.get(name)!.next));
	}
	const unreachable = [...names].filter((name) => !reachable.has(name));
	if (unreachable.length)
		throw new Error(
			`Workflow has unreachable steps: ${unreachable.join(", ")}`,
		);
}

function getNextStep<T extends object>(
	transition?: Transition<T>,
): string | undefined {
	return typeof transition === "string" ? transition : undefined;
}

export async function runWorkflow<T extends object>(
	workflow: Workflow<T>,
	input: Partial<T> = {},
	runOptions: WorkflowRunOptions = {},
): Promise<WorkflowContext> {
	validateWorkflow(workflow);
	const persistenceFailurePolicy =
		runOptions.persistenceFailurePolicy ?? "best-effort";
	if (
		persistenceFailurePolicy !== "best-effort" &&
		persistenceFailurePolicy !== "required"
	) {
		throw new Error(
			`Unknown workflow persistence failure policy "${String(persistenceFailurePolicy)}"`,
		);
	}
	const context: WorkflowContext = {
		id: randomUUID(),
		workflowName: workflow.name,
		startedAt: new Date().toISOString(),
		status: "running",
		steps: [],
		metadata: new Map(workflow.initialMetadata),
		persistenceFailurePolicy,
	};
	context.metadata.set(
		WORKFLOW_DEFINITION_FINGERPRINT,
		workflowDefinitionFingerprint(workflow),
	);
	const steps = new Map(workflow.steps.map((step) => [step.name, step]));
	const maxExecutions = workflow.maxStepExecutions ?? 100;
	let current: string | undefined = workflow.startStep;
	let executions = 0;
	let persistenceDisabled = false;
	let previousStepName: string | undefined;
	let currentStepName: string | undefined;
	let lastStepName: string | undefined;
	let previousToLastStep: string | undefined;
	const eventContext = snapshotWorkflowRunEventContext(
		runOptions.eventContext,
	);
	const emit = (event: WorkflowRunEvent) => {
		const emittedEvent = eventContext
			? Object.freeze({ ...event, eventContext })
			: event;
		runOptions.onEvent?.(emittedEvent);
		if (runOptions.output !== "silent")
			renderWorkflowEvent(emittedEvent);
	};

	const persist = async () => {
		if (persistenceDisabled) return;
		try {
			await persistWorkflowRun(context);
		} catch (error) {
			persistenceDisabled = true;
			const message = error instanceof Error ? error.message : String(error);
			emit({
				type: "persistence.warning",
				runId: context.id,
				workflowName: workflow.name,
				error: message,
			});
			if (persistenceFailurePolicy === "required") {
				throw new Error(
					`Required workflow run persistence failed for run ${context.id}: ${message}`,
					{ cause: error },
				);
			}
		}
	};

	try {
		emit({
			type: "workflow.started",
			runId: context.id,
			workflowName: workflow.name,
		});
		throwIfCancelled(runOptions.signal);
		await persist();
		while (current) {
			throwIfCancelled(runOptions.signal);
			if (executions++ >= maxExecutions)
				throw new Error(
					`Workflow "${workflow.name}" exceeded ${maxExecutions} step executions`,
				);
			const step: Step<T> = steps.get(current)!;
			const attempt =
				context.steps.filter((entry) => entry.name === step.name).length + 1;
			currentStepName =
				attempt > 1 ? `${step.name} (attempt ${attempt})` : step.name;
			const nextPreview = !step.next
				? "End of workflow"
				: typeof step.next === "string"
					? step.next
					: `If ${step.next.check.describe().title} passes: ${step.next.onPass}; otherwise: ${step.next.onFailure}`;
			emit({
				type: "workflow.progress",
				runId: context.id,
				workflowName: workflow.name,
				previousStepName,
				currentStepName,
				next: nextPreview,
			});
			const stepRecord: StepRunRecord = {
				name: step.name,
				attempt,
				status: "running",
				startedAt: new Date().toISOString(),
			};
			context.steps.push(stepRecord);
			await persist();
			emit({
				type: "step.started",
				runId: context.id,
				workflowName: workflow.name,
				stepName: step.name,
				attempt,
			});
			try {
				let skipped = false;
				if (step.preExecutionSwitch) {
					const result = await runCheck(
						step.preExecutionSwitch,
						input,
						context,
						"switch",
						runOptions.signal,
					);
					if (typeof result === "string") {
						emit({
							type: "step.skipped",
							runId: context.id,
							workflowName: workflow.name,
							stepName: step.name,
							attempt,
							reason: result,
						});
						skipped = true;
					}
				}
				if (!skipped && step.preExecutionGate)
					await runCheck(
						step.preExecutionGate,
						input,
						context,
						"gate",
						runOptions.signal,
					);
				if (!skipped && step.action) {
					const action = step.action;
					const title = action.describe().title;
					const operationInput = validateOperationSchema(
						action.inputSchema,
						input,
						"input",
						title,
					);
					const operationContext = validateOperationSchema(
						action.contextSchema,
						metadataValues(context),
						"context",
						title,
					);
					const result = await action.run(operationInput, operationContext, {
						signal: runOptions.signal,
						workflowContext: context,
					});
					if (result !== null)
						throw new Error(`Action "${title}" must return null`);
					throwIfCancelled(runOptions.signal);
				}
				if (!skipped && step.postExecutionGate)
					await runCheck(
						step.postExecutionGate,
						input,
						context,
						"gate",
						runOptions.signal,
					);
				throwIfCancelled(runOptions.signal);

				if (step.next && typeof step.next !== "string") {
					const result: true | string = await runCheck(
						step.next.check,
						input,
						context,
						"transition",
						runOptions.signal,
					);
					current = result === true ? step.next.onPass : step.next.onFailure;
					emit({
						type: "step.routed",
						runId: context.id,
						workflowName: workflow.name,
						stepName: step.name,
						attempt,
						destination: current,
					});
				} else {
					current = getNextStep(step.next);
				}
				stepRecord.status = skipped ? "skipped" : "succeeded";
				stepRecord.finishedAt = new Date().toISOString();
			} catch (error) {
				const cancelled =
					runOptions.signal?.aborted === true ||
					(error instanceof Error && error.name === "ExitPromptError");
				const message = error instanceof Error ? error.message : String(error);
				const failureKind =
					error instanceof AgentFailureError ? error.failureKind : undefined;
				stepRecord.status = cancelled ? "cancelled" : "failed";
				stepRecord.error = message;
				if (failureKind) stepRecord.failureKind = failureKind;
				stepRecord.finishedAt = new Date().toISOString();
				await persist();
				if (cancelled)
					emit({
						type: "step.cancelled",
						runId: context.id,
						workflowName: workflow.name,
						stepName: step.name,
						attempt,
						error: message,
					});
				else
					emit({
						type: "step.failed",
						runId: context.id,
						workflowName: workflow.name,
						stepName: step.name,
						attempt,
						error: message,
						...(failureKind ? { failureKind } : {}),
					});
				if (cancelled) throw error;
				throw new Error(
					`Workflow "${workflow.name}" failed at step "${step.name}": ${message}`,
					{ cause: error },
				);
			}
			await persist();
			emit({
				type: "step.completed",
				runId: context.id,
				workflowName: workflow.name,
				stepName: step.name,
				attempt,
				status: stepRecord.status,
			});
			previousToLastStep = previousStepName;
			lastStepName = step.name;
			previousStepName = step.name;
			currentStepName = undefined;
		}
		context.status = "succeeded";
		context.finishedAt = new Date().toISOString();
		await persist();
		emit({
			type: "workflow.progress",
			runId: context.id,
			workflowName: workflow.name,
			previousStepName: previousToLastStep,
			currentStepName: lastStepName ?? "unknown",
			next: "Workflow completed",
		});
		emit({
			type: "workflow.succeeded",
			runId: context.id,
			workflowName: workflow.name,
		});
		return context;
	} catch (error) {
		const cancelled =
			runOptions.signal?.aborted === true ||
			(error instanceof Error && error.name === "ExitPromptError");
		context.status = cancelled ? "cancelled" : "failed";
		context.error = error instanceof Error ? error.message : String(error);
		context.finishedAt = new Date().toISOString();
		await persist();
		emit({
			type: "workflow.progress",
			runId: context.id,
			workflowName: workflow.name,
			previousStepName,
			currentStepName: currentStepName ?? current ?? lastStepName ?? "unknown",
			next:
				context.status === "cancelled"
					? "Workflow cancelled"
					: "Workflow failed",
		});
		if (cancelled)
			emit({
				type: "workflow.cancelled",
				runId: context.id,
				workflowName: workflow.name,
				error: context.error,
			});
		else
			emit({
				type: "workflow.failed",
				runId: context.id,
				workflowName: workflow.name,
				error: context.error,
			});
		throw error;
	}
}
