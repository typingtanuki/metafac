import { z } from "zod";

const names = z.array(z.string().trim().min(1).max(128)).max(256);
const policyV1Schema = z.object({
  version: z.literal(1),
  defaults: z.object({ maxAttempts: z.number().int().min(1).max(10), timeoutMs: z.number().int().min(1_000).max(3_600_000) }).strict(),
  allowedTools: names,
  network: z.object({ enabled: z.boolean(), hosts: names.optional() }).strict(),
  retentionDays: z.number().int().min(1).max(365),
  requireReview: z.boolean(),
}).strict();
const policyV2Schema = z.object({
  version: z.literal(2),
  workflowDefaults: z.object({ maxAttempts: z.number().int().min(1).max(10), timeoutMs: z.number().int().min(1_000).max(3_600_000), requiredChecks: names }).strict(),
  approvedTools: names,
  networkPolicy: z.object({ mode: z.enum(["disabled", "allowlist"]), allowedHosts: names }).strict(),
  artifactRetentionDays: z.number().int().min(1).max(365),
  reviewGates: z.object({ requireHumanBeforeRelease: z.boolean(), requireHumanForHighRisk: z.boolean() }).strict(),
}).strict();
export type FactoryPolicy = z.infer<typeof policyV2Schema>;

/** Validates versioned caller-owned policy and migrates the previous v1 shape. */
export function parseFactoryPolicy(value: unknown): FactoryPolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Factory policy must be a versioned object");
  const version = (value as { version?: unknown }).version;
  if (version === 2) return validatePolicy(policyV2Schema.parse(value));
  if (version === 1) {
    const old = policyV1Schema.parse(value);
    return validatePolicy(policyV2Schema.parse({
      version: 2,
      workflowDefaults: { ...old.defaults, requiredChecks: [] },
      approvedTools: old.allowedTools,
      networkPolicy: { mode: old.network.enabled ? "allowlist" : "disabled", allowedHosts: old.network.enabled ? old.network.hosts ?? [] : [] },
      artifactRetentionDays: old.retentionDays,
      reviewGates: { requireHumanBeforeRelease: old.requireReview, requireHumanForHighRisk: old.requireReview },
    }));
  }
  throw new Error(`Unsupported factory policy version: ${String(version)}`);
}

function validatePolicy(policy: FactoryPolicy): FactoryPolicy {
  if (policy.networkPolicy.mode === "allowlist" && policy.networkPolicy.allowedHosts.length === 0) {
    throw new Error("Network allowlist mode requires at least one approved host");
  }
  for (const [label, values] of [
    ["approvedTools", policy.approvedTools],
    ["requiredChecks", policy.workflowDefaults.requiredChecks],
    ["allowedHosts", policy.networkPolicy.allowedHosts],
  ] as const) {
    if (new Set(values).size !== values.length) throw new Error(`Factory policy ${label} must be unique`);
  }
  return policy;
}

/** Validates policy before invoking a run callback. */
export async function runWithFactoryPolicy<T>(
  value: unknown,
  run: (policy: FactoryPolicy) => Promise<T>,
): Promise<T> {
  const policy = parseFactoryPolicy(value);
  return run(policy);
}
