export type CheckResult = true | string;
export type WorkflowMetadata = Map<string, unknown>;
export type CheckOptions<T extends object> = T & { metadata: ReadonlyMap<string, unknown> };
export type ActionOptions<T extends object> = T & { metadata: WorkflowMetadata };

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
  dependsOn?: string[];
} & StepStages<T> & AtLeastOneStage<T>;

export type Workflow<T extends object> = {
  name: string;
  description: string;
  steps: Step<T>[];
  initialMetadata?: ReadonlyMap<string, unknown>;
};
