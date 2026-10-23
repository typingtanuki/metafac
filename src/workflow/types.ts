export type CheckResult = true | string;
export type WorkflowMetadata = Map<string, unknown>;
export type CheckOptions<T extends object> = Readonly<Partial<T>> & { metadata: ReadonlyMap<string, unknown> };
export type ActionOptions<T extends object> = Partial<T> & { metadata: WorkflowMetadata };

export type Check<T extends object> = {
  name: string;
  description: string;
  check: (options: CheckOptions<T>) => CheckResult | Promise<CheckResult>;
};

export type Action<T extends object> = {
  name: string;
  description: string;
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

export type RegisteredWorkflow = Workflow<any>;
