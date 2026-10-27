export type CheckResult = true | string;
export type WorkflowMetadata = Map<string, unknown>;
export type StepRunStatus = "running" | "succeeded" | "skipped" | "failed" | "cancelled";
export type WorkflowRunStatus = "running" | "succeeded" | "failed" | "cancelled";
export type WorkflowRunEvent =
  | { type: "workflow.started"; runId: string; workflowName: string }
  | { type: "workflow.progress"; runId: string; workflowName: string; previousStepName?: string; currentStepName: string; next: string }
  | { type: "step.started"; runId: string; workflowName: string; stepName: string; attempt: number }
  | { type: "step.skipped"; runId: string; workflowName: string; stepName: string; attempt: number; reason: string }
  | { type: "step.routed"; runId: string; workflowName: string; stepName: string; attempt: number; destination: string }
  | { type: "step.completed"; runId: string; workflowName: string; stepName: string; attempt: number; status: "succeeded" | "skipped" }
  | { type: "step.failed"; runId: string; workflowName: string; stepName: string; attempt: number; error: string }
  | { type: "step.cancelled"; runId: string; workflowName: string; stepName: string; attempt: number; error: string }
  | { type: "workflow.succeeded"; runId: string; workflowName: string }
  | { type: "workflow.failed"; runId: string; workflowName: string; error: string }
  | { type: "workflow.cancelled"; runId: string; workflowName: string; error: string }
  | { type: "persistence.warning"; runId: string; workflowName: string; error: string };

export type WorkflowPersistenceFailurePolicy = "best-effort" | "required";

export type WorkflowRunOptions = {
  output?: "console" | "silent";
  onEvent?: (event: WorkflowRunEvent) => void;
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

export type WorkflowContextView = Omit<Readonly<WorkflowContext>, "metadata" | "steps"> & {
  metadata: ReadonlyMap<string, unknown>;
  steps: readonly Readonly<StepRunRecord>[];
};

export type CheckOptions<T extends object> = Readonly<Partial<T>> & { context: WorkflowContextView; signal?: AbortSignal };
export type ActionOptions<T extends object> = Partial<T> & { context: WorkflowContext; signal?: AbortSignal };

export type MetadataRequirement = string;

export type Check<T extends object> = {
  name: string;
  description: string;
  requiresMetadata?: readonly MetadataRequirement[];
  check: (options: CheckOptions<T>) => CheckResult | Promise<CheckResult>;
};

export type Action<T extends object> = {
  name: string;
  description: string;
  requiresMetadata?: readonly MetadataRequirement[];
  execute: (options: ActionOptions<T>) => void | Promise<void>;
};

export type Transition<T extends object> =
  | string
  | { check: Check<T>; onPass: string; onFailure: string };

type StepStages<T extends object> = {
  preExecutionGate?: Check<T>;
  preExecutionSwitch?: Check<T>;
  action?: Action<T>;
  postExecutionGate?: Check<T>;
};

type AtLeastOneStage<T extends object> =
  | { preExecutionGate: Check<T> }
  | { preExecutionSwitch: Check<T> }
  | { action: Action<T> }
  | { postExecutionGate: Check<T> };

export type Step<T extends object> = {
  name: string;
  description: string;
  next?: Transition<T>;
} & StepStages<T> & AtLeastOneStage<T>;

export type Workflow<T extends object> = {
  name: string;
  description: string;
  startStep: string;
  steps: Step<T>[];
  maxStepExecutions?: number;
  initialMetadata?: ReadonlyMap<string, unknown>;
};

