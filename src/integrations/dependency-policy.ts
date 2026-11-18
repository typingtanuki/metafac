import { z } from "zod";

export const DEPENDENCY_POLICY_ECOSYSTEMS = ["kotlin-java", "rust", "go", "typescript", "dotnet"] as const;
export type DependencyPolicyEcosystem = (typeof DEPENDENCY_POLICY_ECOSYSTEMS)[number];
export type DependencyPolicyCoverage = "complete" | "partial" | "unsupported";
export type DependencyPolicyResult = {
  ecosystem: DependencyPolicyEcosystem;
  coverage: DependencyPolicyCoverage;
  dataSource: string;
  scanScope: string[];
  limitations: string[];
  passed: boolean;
  findings: { id: string; severity: "critical" | "high" | "medium" | "low" | "unknown"; summary: string }[];
};

const findingSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low", "unknown"]),
  summary: z.string().min(1),
}).strict();
const resultSchema = z.object({
  ecosystem: z.enum(DEPENDENCY_POLICY_ECOSYSTEMS),
  coverage: z.enum(["complete", "partial", "unsupported"]),
  dataSource: z.string().min(1),
  scanScope: z.array(z.string().min(1)).min(1),
  limitations: z.array(z.string().min(1)).min(1),
  passed: z.boolean(),
  findings: z.array(findingSchema),
}).strict();

/** Validates a caller-provided scanner result without asserting ecosystem parity. */
export function normalizeDependencyPolicyResult(input: DependencyPolicyResult): DependencyPolicyResult {
  const result = resultSchema.parse(input);
  if (result.coverage === "unsupported" && result.passed) {
    throw new Error("Unsupported dependency policy coverage cannot pass");
  }
  if (result.coverage === "complete" && result.limitations.some((limitation) => !limitation.trim())) {
    throw new Error("Complete coverage still requires explicit limitation details");
  }
  if (result.findings.length > 0 && result.passed) {
    throw new Error("Dependency policy results with findings cannot pass");
  }
  return {
    ...result,
    scanScope: [...new Set(result.scanScope)],
    limitations: [...new Set(result.limitations)],
    findings: result.findings.map((finding) => ({ ...finding })),
  };
}
