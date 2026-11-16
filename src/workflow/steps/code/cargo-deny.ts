import { z } from "zod";
import {
  runCargoDenyChecks,
  type CargoDenyOptions,
  type CargoDenyResult,
  type CargoDenyRuntime,
} from "../../../integrations/cargo-deny.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const CARGO_DENY_RESULTS = "cargoDenyResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Git repository containing the Cargo workspace and deny.toml.") })
  .describe("Repository for explicitly selected cargo-deny dependency policy checks.");
const contextSchema = z.object({}).describe("Cargo Deny checks need no prior workflow context.");
type CargoDenySelection = Omit<CargoDenyOptions, "repositoryPath">;
export type CargoDenyStepResult = Omit<CargoDenyResult, "passed"> & { passed: boolean; sourceFingerprint: string; sourceStable: boolean };

/** Creates one caller-owned step for explicitly selected cargo-deny policy checks. */
export function createCargoDenyStep(
  selection: CargoDenySelection,
  runtime: CargoDenyRuntime = {},
): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection, checks: Object.freeze([...selection.checks]) });
  const description = `Checks Rust dependencies with cargo-deny: ${scopedSelection.checks.join(", ")}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "check-rust-dependency-policy",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Check Rust dependency policy",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "network-read"],
      credentials: [],
      requiredTools: ["cargo", "cargo-deny"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Cargo Deny checks require workflow runtime context");
      const repositoryPath = input.repositoryPath;
      const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
      const result = await runCargoDenyChecks({ repositoryPath, ...scopedSelection }, runtime);
      const sourceStable = sourceFingerprint === await workingTreeFingerprint(repositoryPath);
      const failures = [result.failure, ...(sourceStable ? [] : ["Cargo Deny changed the source tree during execution"])].filter((value): value is string => Boolean(value));
      const evidence: CargoDenyStepResult = {
        ...result,
        passed: result.passed && sourceStable,
        summary: sourceStable ? result.summary : "Cargo Deny changed the source tree during execution",
        ...(failures.length ? { failure: failures.join("; ") } : {}),
        sourceFingerprint,
        sourceStable,
      };
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(CARGO_DENY_RESULTS);
      metadata.set(CARGO_DENY_RESULTS, [...(Array.isArray(previous) ? previous : []), evidence]);
      if (!sourceStable) throw new Error(`${evidence.failure}`);
      if (!result.passed) throw new Error(result.summary);
      return null;
    },
  };
  return { name: "Check Rust dependency policy", description, action };
}
