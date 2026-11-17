import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { constants as fsConstants } from "node:fs";
import { access, stat, realpath } from "node:fs/promises";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);
export const DEFAULT_KUBERNETES_DEPLOYMENT_TIMEOUT_MS = 300_000;
export const MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS = 300_000;
const MAX_KUBECTL_OUTPUT_BYTES = 1_048_576;
const INSPECTION_TIMEOUT_MS = 5_000;
const AUTHORIZATION_TIMEOUT_MS = 30_000;

export type KubernetesDeploymentTarget = Readonly<{
  context: string;
  namespace: string;
  deployment: string;
  container: string;
}>;

export type KubernetesDeploymentOptions = Readonly<{
  kubeconfigPath: string;
  target: KubernetesDeploymentTarget;
  image: string;
  timeoutMs?: number;
}>;

export type KubernetesDeploymentState = Readonly<{
  target: KubernetesDeploymentTarget;
  image: string;
  resourceVersion: string;
  generation: number;
  observedGeneration: number;
  replicas: number;
  updatedReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  ready: boolean;
}>;

export type KubernetesDeploymentCommandResult = Readonly<{
  exitCode: number | null;
  stdout?: string;
  timedOut?: boolean;
  launchErrorCode?: string;
  commandError?: boolean;
}>;

export type KubernetesDeploymentRuntime = Readonly<{
  run?: (
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<KubernetesDeploymentCommandResult>;
}>;

export type KubernetesDeploymentAuthorizationRequest = Readonly<{
  operation: "deploy-kubernetes-image";
  target: KubernetesDeploymentTarget;
  image: string;
  artifactDigest: string;
  currentImage: string;
  currentGeneration: number;
  candidateSha256: string;
}>;

export type KubernetesDeploymentAuthorizationDecision =
  | Readonly<{ decision: "denied" }>
  | Readonly<{
      decision: "approved";
      candidateSha256: string;
      approvalId: string;
      approvedBy: string;
      approvedAt: string;
    }>;

export type KubernetesDeploymentAuthorizer = (
  request: KubernetesDeploymentAuthorizationRequest,
) => Promise<KubernetesDeploymentAuthorizationDecision>;

export type KubernetesDeploymentResult = Readonly<{
  outcome: "deployed" | "already-current" | "denied" | "failed" | "unknown";
  target: KubernetesDeploymentTarget;
  image: string;
  artifactDigest: string;
  state?: KubernetesDeploymentState;
  approvalId?: string;
  summary: string;
}>;

type ValidatedOptions = {
  kubeconfigPath: string;
  target: KubernetesDeploymentTarget;
  image: string;
  artifactDigest: string;
  timeoutMs: number;
};

type KubernetesObject = Record<string, unknown>;

function record(value: unknown): KubernetesObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as KubernetesObject)
    : undefined;
}

function requiredText(value: unknown, label: string, maximumLength = 512): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > maximumLength ||
    /[\0\r\n]/u.test(value)
  ) {
    throw new Error(`${label} is required and must be valid text`);
  }
  return value;
}

function validateTarget(target: KubernetesDeploymentTarget): KubernetesDeploymentTarget {
  if (!target || typeof target !== "object") throw new Error("Kubernetes deployment target is required");
  const context = requiredText(target.context, "Kubernetes context");
  const namespace = requiredText(target.namespace, "Kubernetes namespace", 63);
  const deployment = requiredText(target.deployment, "Kubernetes deployment", 253);
  const container = requiredText(target.container, "Kubernetes container", 63);
  const dnsLabel = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
  const dnsSubdomain = /^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u.test(context)) throw new Error("Kubernetes context name is invalid");
  if (!dnsLabel.test(namespace)) throw new Error("Kubernetes namespace must be a DNS label");
  if (!dnsSubdomain.test(deployment)) throw new Error("Kubernetes deployment name must be a DNS subdomain");
  if (!dnsLabel.test(container)) throw new Error("Kubernetes container name must be a DNS label");
  return Object.freeze({ context, namespace, deployment, container });
}

function imageDigest(image: string): string {
  requiredText(image, "Container image", 2_048);
  const match = /^[a-z0-9][a-z0-9._/:+-]*@sha256:([a-f0-9]{64})$/u.exec(image);
  if (!match) throw new Error("Container image must be pinned to a lowercase SHA-256 digest");
  return match[1]!;
}

function validateTimeout(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_KUBERNETES_DEPLOYMENT_TIMEOUT_MS;
  if (
    !Number.isInteger(timeout) ||
    timeout < 1_000 ||
    timeout > MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS
  ) {
    throw new Error(`Kubernetes deployment timeout must be between 1000 and ${MAX_KUBERNETES_DEPLOYMENT_TIMEOUT_MS} milliseconds`);
  }
  return timeout;
}

async function validateKubeconfigPath(value: unknown): Promise<string> {
  const selected = requiredText(value, "Kubeconfig path", 4_096);
  if (!isAbsolute(selected)) throw new Error("Kubeconfig path must be absolute");
  const kubeconfigPath = await realpath(selected).catch(() => undefined);
  if (!kubeconfigPath || !(await stat(kubeconfigPath).then((info) => info.isFile(), () => false))) {
    throw new Error("Kubeconfig path must resolve to a readable regular file");
  }
  await access(kubeconfigPath, fsConstants.R_OK).catch(() => {
    throw new Error("Kubeconfig path must resolve to a readable regular file");
  });
  return kubeconfigPath;
}

async function validateOptions(options: KubernetesDeploymentOptions): Promise<ValidatedOptions> {
  if (!options || typeof options !== "object") throw new Error("Kubernetes deployment options are required");
  return {
    kubeconfigPath: await validateKubeconfigPath(options.kubeconfigPath),
    target: validateTarget(options.target),
    image: requiredText(options.image, "Container image", 2_048),
    artifactDigest: imageDigest(options.image),
    timeoutMs: validateTimeout(options.timeoutMs),
  };
}

function kubectlScopeArgs(input: Pick<ValidatedOptions, "kubeconfigPath" | "target">): string[] {
  return [
    `--kubeconfig=${input.kubeconfigPath}`,
    `--context=${input.target.context}`,
    `--namespace=${input.target.namespace}`,
  ];
}

async function runKubectl(
  args: readonly string[],
  timeoutMs: number,
  runtime: KubernetesDeploymentRuntime,
): Promise<KubernetesDeploymentCommandResult> {
  try {
    if (runtime.run) return await runtime.run(args, timeoutMs);
    const result = await execFile("kubectl", [...args], {
      timeout: timeoutMs,
      maxBuffer: MAX_KUBECTL_OUTPUT_BYTES,
      windowsHide: true,
      encoding: "utf8",
    });
    return { exitCode: 0, stdout: result.stdout };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string;
      killed?: boolean;
    };
    const stdout = typeof failure.stdout === "string" ? failure.stdout : undefined;
    if (failure.code === "ETIMEDOUT" || failure.killed) {
      return { exitCode: null, ...(stdout ? { stdout } : {}), timedOut: true };
    }
    if (typeof failure.code === "number") {
      return { exitCode: failure.code, ...(stdout ? { stdout } : {}) };
    }
    const code = typeof failure.code === "string" ? failure.code : undefined;
    if (code && ["ENOENT", "EACCES", "ENOTDIR"].includes(code)) {
      return { exitCode: null, launchErrorCode: code };
    }
    return { exitCode: null, ...(stdout ? { stdout } : {}), commandError: true };
  }
}

function commandArgs(
  input: Pick<ValidatedOptions, "kubeconfigPath" | "target">,
  command: readonly string[],
): string[] {
  return [...kubectlScopeArgs(input), ...command];
}

function count(value: unknown, label: string, fallback = 0): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`Kubernetes deployment returned an invalid ${label}`);
  }
  return value as number;
}

function parseDeploymentState(
  output: string,
  target: KubernetesDeploymentTarget,
): KubernetesDeploymentState {
  if (Buffer.byteLength(output, "utf8") > MAX_KUBECTL_OUTPUT_BYTES) {
    throw new Error("Kubernetes deployment response exceeded the output limit");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("Kubernetes deployment returned malformed JSON");
  }
  const object = record(parsed);
  const metadata = record(object?.metadata);
  const spec = record(object?.spec);
  const template = record(spec?.template);
  const templateSpec = record(template?.spec);
  const status = record(object?.status);
  const containers = templateSpec?.containers;
  if (
    metadata?.name !== target.deployment ||
    metadata.namespace !== target.namespace ||
    !Array.isArray(containers)
  ) {
    throw new Error("Kubernetes returned a different or malformed deployment target");
  }
  const matches = containers
    .map(record)
    .filter((container) => container?.name === target.container);
  if (matches.length !== 1 || typeof matches[0]?.image !== "string") {
    throw new Error("Kubernetes deployment does not contain exactly one selected container image");
  }
  const resourceVersion = requiredText(metadata.resourceVersion, "Kubernetes resource version");
  const generation = count(metadata.generation, "generation");
  if (generation < 1) throw new Error("Kubernetes deployment returned an invalid generation");
  const replicas = count(spec?.replicas, "replica count", 1);
  const observedGeneration = count(status?.observedGeneration, "observed generation");
  const updatedReplicas = count(status?.updatedReplicas, "updated replicas");
  const readyReplicas = count(status?.readyReplicas, "ready replicas");
  const availableReplicas = count(status?.availableReplicas, "available replicas");
  const ready =
    replicas > 0 &&
    observedGeneration >= generation &&
    updatedReplicas >= replicas &&
    readyReplicas >= replicas &&
    availableReplicas >= replicas;
  return Object.freeze({
    target,
    image: matches[0]!.image as string,
    resourceVersion,
    generation,
    observedGeneration,
    replicas,
    updatedReplicas,
    readyReplicas,
    availableReplicas,
    ready,
  });
}

async function inspectValidated(
  input: Pick<ValidatedOptions, "kubeconfigPath" | "target">,
  timeoutMs: number,
  runtime: KubernetesDeploymentRuntime,
): Promise<KubernetesDeploymentState> {
  const result = await runKubectl(
    commandArgs(input, ["get", "deployment", input.target.deployment, "--output=json"]),
    timeoutMs,
    runtime,
  );
  if (result.timedOut) throw new Error("Kubernetes deployment inspection timed out");
  if (result.launchErrorCode) throw new Error(`Could not launch kubectl (${result.launchErrorCode})`);
  if (result.commandError || result.exitCode !== 0) {
    throw new Error("Kubernetes deployment inspection failed");
  }
  if (typeof result.stdout !== "string") throw new Error("Kubernetes deployment response was empty");
  return parseDeploymentState(result.stdout, input.target);
}

/** Reads only the selected deployment/container state; raw Kubernetes JSON is never returned. */
export async function inspectKubernetesDeployment(
  options: Pick<KubernetesDeploymentOptions, "kubeconfigPath" | "target" | "timeoutMs">,
  runtime: KubernetesDeploymentRuntime = {},
): Promise<KubernetesDeploymentState> {
  if (!options || typeof options !== "object") throw new Error("Kubernetes inspection options are required");
  const input = {
    kubeconfigPath: await validateKubeconfigPath(options.kubeconfigPath),
    target: validateTarget(options.target),
  };
  return inspectValidated(input, validateTimeout(options.timeoutMs), runtime);
}

function candidateDigest(request: Omit<KubernetesDeploymentAuthorizationRequest, "candidateSha256">): string {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

function boundedAuthorization(
  authorize: KubernetesDeploymentAuthorizer,
  request: KubernetesDeploymentAuthorizationRequest,
  timeoutMs: number,
): Promise<KubernetesDeploymentAuthorizationDecision> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    Promise.resolve().then(() => authorize(request)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Kubernetes deployment authorization timed out")), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function result(
  input: ValidatedOptions,
  outcome: KubernetesDeploymentResult["outcome"],
  summary: string,
  state?: KubernetesDeploymentState,
  approvalId?: string,
): KubernetesDeploymentResult {
  return Object.freeze({
    outcome,
    target: input.target,
    image: input.image,
    artifactDigest: input.artifactDigest,
    ...(state ? { state } : {}),
    ...(approvalId ? { approvalId } : {}),
    summary,
  });
}

function remaining(deadline: number): number {
  return Math.max(0, deadline - Date.now());
}

/**
 * Authorizes a digest-pinned image for one explicit Kubernetes target, patches
 * the selected container with a resource-version precondition, and reads the
 * deployment back before classifying the result. Never retries or rolls back.
 */
export async function deployKubernetesImage(
  options: KubernetesDeploymentOptions,
  authorize: KubernetesDeploymentAuthorizer,
  runtime: KubernetesDeploymentRuntime = {},
): Promise<KubernetesDeploymentResult> {
  const input = await validateOptions(options);
  const deadline = Date.now() + input.timeoutMs;
  const reserveInspectionMs = Math.min(INSPECTION_TIMEOUT_MS, Math.max(1, Math.floor(input.timeoutMs / 4)));
  let before: KubernetesDeploymentState;
  try {
    const inspectionTimeout = Math.min(INSPECTION_TIMEOUT_MS, remaining(deadline));
    if (inspectionTimeout < 1) throw new Error("Deployment deadline expired");
    before = await inspectValidated(input, inspectionTimeout, runtime);
  } catch {
    return result(input, "failed", "Initial Kubernetes state inspection failed; no deployment write was attempted");
  }
  if (before.image === input.image) {
    return before.ready
      ? result(input, "already-current", "The selected digest is already deployed and ready", before)
      : result(input, "unknown", "The selected digest is present but the deployment is not ready; inspect before retrying", before);
  }
  if (typeof authorize !== "function") {
    return result(input, "failed", "A host-owned Kubernetes deployment authorizer is required", before);
  }
  const authorizationBudget = Math.min(AUTHORIZATION_TIMEOUT_MS, remaining(deadline) - reserveInspectionMs);
  if (authorizationBudget < 1) {
    return result(input, "failed", "Deployment deadline expired before authorization; no deployment write was attempted", before);
  }
  const unsignedRequest = Object.freeze({
    operation: "deploy-kubernetes-image" as const,
    target: input.target,
    image: input.image,
    artifactDigest: input.artifactDigest,
    currentImage: before.image,
    currentGeneration: before.generation,
  });
  const request: KubernetesDeploymentAuthorizationRequest = Object.freeze({
    ...unsignedRequest,
    candidateSha256: candidateDigest(unsignedRequest),
  });
  let decision: unknown;
  try {
    decision = await boundedAuthorization(authorize, request, authorizationBudget);
  } catch {
    return result(input, "failed", "Deployment authorization failed or timed out; no deployment write was attempted", before);
  }
  if (record(decision)?.decision === "denied") {
    return result(input, "denied", "Kubernetes deployment was denied", before);
  }
  const approval = record(decision);
  if (
    approval?.decision !== "approved" ||
    approval.candidateSha256 !== request.candidateSha256 ||
    typeof approval.approvalId !== "string" ||
    approval.approvalId.length > 512 ||
    !approval.approvalId.trim() ||
    /[\0\r\n]/u.test(approval.approvalId) ||
    typeof approval.approvedBy !== "string" ||
    approval.approvedBy.length > 512 ||
    !approval.approvedBy.trim() ||
    /[\0\r\n]/u.test(approval.approvedBy) ||
    typeof approval.approvedAt !== "string" ||
    approval.approvedAt.length > 128 ||
    /[\0\r\n]/u.test(approval.approvedAt) ||
    !Number.isFinite(Date.parse(approval.approvedAt))
  ) {
    return result(input, "failed", "Deployment authorization was invalid; no deployment write was attempted", before);
  }
  const approvalId = approval.approvalId;
  const preconditionBudget = remaining(deadline) - reserveInspectionMs;
  if (preconditionBudget < 1) {
    return result(input, "failed", "Deployment deadline expired before the authorized write", before, approvalId);
  }
  let current: KubernetesDeploymentState;
  try {
    current = await inspectValidated(input, Math.min(INSPECTION_TIMEOUT_MS, preconditionBudget), runtime);
  } catch {
    return result(input, "failed", "Could not revalidate Kubernetes state after authorization; no write was attempted", before, approvalId);
  }
  if (current.image === input.image && current.ready) {
    return result(input, "already-current", "The selected digest became ready before the write", current, approvalId);
  }
  if (current.image !== before.image || current.generation !== before.generation) {
    return result(input, "failed", "Kubernetes deployment changed after authorization; no write was attempted", current, approvalId);
  }
  const patch = JSON.stringify({
    metadata: { resourceVersion: current.resourceVersion },
    spec: {
      template: {
        spec: {
          containers: [{ name: input.target.container, image: input.image }],
        },
      },
    },
  });
  const patchBudget = remaining(deadline) - reserveInspectionMs;
  if (patchBudget < 1) {
    return result(input, "failed", "Deployment deadline expired before the Kubernetes write", current, approvalId);
  }
  const patchResult = await runKubectl(
    commandArgs(input, [
      "patch",
      `deployment/${input.target.deployment}`,
      "--type=strategic",
      `--patch=${patch}`,
      "--output=name",
    ]),
    patchBudget,
    runtime,
  );
  if (patchResult.launchErrorCode) {
    return result(input, "failed", `Could not launch kubectl (${patchResult.launchErrorCode}); no deployment write was attempted`, current, approvalId);
  }
  if (!patchResult.timedOut && !patchResult.commandError && patchResult.exitCode === 0) {
    const rolloutBudget = remaining(deadline) - reserveInspectionMs;
    if (rolloutBudget >= 1_000) {
      await runKubectl(
        commandArgs(input, [
          "rollout",
          "status",
          `deployment/${input.target.deployment}`,
          `--timeout=${rolloutBudget}ms`,
        ]),
        rolloutBudget,
        runtime,
      ).catch(() => undefined);
    }
  }
  const readbackBudget = Math.min(INSPECTION_TIMEOUT_MS, remaining(deadline));
  if (readbackBudget < 1) {
    return result(input, "unknown", "Kubernetes write was attempted but read-after-write inspection timed out; inspect before retrying", undefined, approvalId);
  }
  let after: KubernetesDeploymentState;
  try {
    after = await inspectValidated(input, readbackBudget, runtime);
  } catch {
    return result(input, "unknown", "Kubernetes write was attempted but read-after-write inspection failed; inspect before retrying", undefined, approvalId);
  }
  if (after.image === input.image && after.ready) {
    return result(input, "deployed", "Read-after-write inspection confirms the selected digest is ready", after, approvalId);
  }
  if (
    !patchResult.timedOut &&
    !patchResult.commandError &&
    patchResult.exitCode !== 0 &&
    after.image === before.image &&
    after.generation === before.generation
  ) {
    return result(input, "failed", "Kubernetes rejected the patch and read-after-write inspection confirms the prior state", after, approvalId);
  }
  return result(input, "unknown", "Deployment state does not confirm the selected digest is ready; inspect before retrying", after, approvalId);
}
