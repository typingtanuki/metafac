import type * as z from "zod";
import type { AgentFailureKind } from "../integrations/process-diagnostics.js";
import type {
	MetafacCheck,
	MetafacStep,
	PluginRuntimeContext,
} from "../plugins/types.js";
export type CheckResult = true | string;
export type WorkflowMetadata = Map<string, unknown>;
export type StepRunStatus =
	| "running"
	| "succeeded"
	| "skipped"
	| "failed"
	| "cancelled";
export type WorkflowRunStatus =
	| "running"
	| "succeeded"
	| "failed"
	| "cancelled";
export type WorkflowRunEventContext = Readonly<{
	correlationId?: string;
	origin?: string;
	toolVersions?: Readonly<Record<string, string>>;
	authorizationDecisions?: readonly Readonly<{
		operation: string;
		decision: "allow" | "deny" | "unknown";
		referenceId?: string;
	}>[];
	artifactIds?: readonly string[];
	redactedFields?: readonly string[];
	redactionPolicy?: string;
}>;

type WorkflowRunEventDetails =
	| { type: "workflow.started"; runId: string; workflowName: string }
	| {
			type: "workflow.progress";
			runId: string;
			workflowName: string;
			previousStepName?: string;
			currentStepName: string;
			next: string;
	  }
	| {
			type: "step.started";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
	  }
	| {
			type: "step.skipped";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
			reason: string;
	  }
	| {
			type: "step.routed";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
			destination: string;
	  }
	| {
			type: "step.completed";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
			status: "succeeded" | "skipped";
	  }
	| {
			type: "step.failed";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
			error: string;
			failureKind?: AgentFailureKind;
	  }
	| {
			type: "step.cancelled";
			runId: string;
			workflowName: string;
			stepName: string;
			attempt: number;
			error: string;
	  }
	| { type: "workflow.succeeded"; runId: string; workflowName: string }
	| {
			type: "workflow.failed";
			runId: string;
			workflowName: string;
			error: string;
	  }
	| {
			type: "workflow.cancelled";
			runId: string;
			workflowName: string;
			error: string;
	  }
	| {
			type: "persistence.warning";
			runId: string;
			workflowName: string;
			error: string;
	  };

export type WorkflowRunEvent = WorkflowRunEventDetails & {
	eventContext?: WorkflowRunEventContext;
};

export type WorkflowPersistenceFailurePolicy = "best-effort" | "required";

export type WorkflowRunOptions = {
	output?: "console" | "silent";
	onEvent?: (event: WorkflowRunEvent) => void;
	eventContext?: WorkflowRunEventContext;
	signal?: AbortSignal;
	persistenceFailurePolicy?: WorkflowPersistenceFailurePolicy;
};

export type StepRunRecord = {
	name: string;
	attempt: number;
	status: StepRunStatus;
	startedAt: string;
	finishedAt?: string;
	error?: string;
	failureKind?: AgentFailureKind;
};

export type WorkflowContext = {
	id: string;
	workflowName: string;
	startedAt: string;
	finishedAt?: string;
	status: WorkflowRunStatus;
	error?: string;
	steps: StepRunRecord[];
	metadata: WorkflowMetadata;
	persistenceFailurePolicy?: WorkflowPersistenceFailurePolicy;
};

export type WorkflowContextView = Omit<
	Readonly<WorkflowContext>,
	"metadata" | "steps"
> & {
	metadata: ReadonlyMap<string, unknown>;
	steps: readonly Readonly<StepRunRecord>[];
};

/** Runtime-only access to mutable workflow state; context schemas stay JSON-compatible. */
export type WorkflowActionRuntime = PluginRuntimeContext & {
	workflowContext: WorkflowContext;
};
/** Workflow adapter over an effectful operation; outputs are recorded in workflow runtime state. */

export type Action<
	T extends object,
	InputSchema extends z.ZodType = z.ZodType,
	ContextSchema extends z.ZodType = z.ZodType,
> = Omit<MetafacStep<InputSchema, ContextSchema, null>, "run"> & {
	run(
		input: z.input<InputSchema>,
		context: z.input<ContextSchema>,
		runtime?: WorkflowActionRuntime,
	): null | Promise<null>;
};

export type Check<
	T extends object,
	InputSchema extends z.ZodType = z.ZodType,
	ContextSchema extends z.ZodType = z.ZodType,
> = MetafacCheck<InputSchema, ContextSchema, CheckResult>;

export type Transition<T extends object> =
	| string
	| { check: Check<T, any, any>; onPass: string; onFailure: string };

type StepStages<T extends object> = {
	preExecutionGate?: Check<T, any, any>;
	preExecutionSwitch?: Check<T, any, any>;
	action?: Action<T, any, any>;
	postExecutionGate?: Check<T, any, any>;
};

type AtLeastOneStage<T extends object> =
	| { preExecutionGate: Check<T, any, any> }
	| { preExecutionSwitch: Check<T, any, any> }
	| { action: Action<T, any, any> }
	| { postExecutionGate: Check<T, any, any> };

/** Graph node only; executable contracts are declared by its Actions and Checks. */
export type Step<T extends object> = {
	name: string;
	description: string;
	next?: Transition<T>;
} & StepStages<T> &
	AtLeastOneStage<T>;
export type Workflow<T extends object> = {
	name: string;
	description: string;
	startStep: string;
	steps: Step<T>[];
	maxStepExecutions?: number;
	initialMetadata?: ReadonlyMap<string, unknown>;
};
