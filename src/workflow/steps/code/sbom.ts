import { z } from "zod";
import { generateSbom, type SbomFormat, type SbomResult, type SbomRuntime, type SbomTarget } from "../../../integrations/sbom.js";
import type { Action, Check, Step } from "../../types.js";
import { checkMetadata } from "../../checks/contract.js";

export const SBOM_RESULTS = "sbomResults";
const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("source-directory"), path: z.string().min(1).describe("Repository-relative source directory to inventory.") }),
  z.object({ kind: z.literal("package"), path: z.string().min(1).describe("Repository-relative package archive or package file to inventory.") }),
  z.object({ kind: z.literal("binary"), path: z.string().min(1).describe("Repository-relative binary file to inventory.") }),
  z.object({ kind: z.literal("image"), reference: z.string().min(1).describe("Credential-free immutable image reference pinned by sha256 digest."), source: z.enum(["registry", "docker", "podman", "containerd"]).describe("Explicit image transport; registry reads may access the network.") }),
]).describe("One explicit source directory, package, binary, or immutable container image.");
const inputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Git repository containing the selected local target and output."),
  target: targetSchema,
  format: z.enum(["cyclonedx-json", "spdx-json"]).describe("Standards-based JSON output format."),
  outputPath: z.string().min(1).describe("New repository-relative .json output path; existing files are never overwritten."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Timeout for each Syft command; defaults to five minutes."),
}).describe("Generate an artifact-scoped SPDX or CycloneDX SBOM with Syft.");
const contextSchema = z.object({}).describe("SBOM generation does not require previous workflow context.");

export function createSbomStep(runtime: SbomRuntime = {}): Step<{
  repositoryPath: string;
  target: SbomTarget;
  format: SbomFormat;
  outputPath: string;
  timeoutMs?: number;
}> {
  type Input = { repositoryPath: string; target: SbomTarget; format: SbomFormat; outputPath: string; timeoutMs?: number };
  const action: Action<Input, typeof inputSchema, typeof contextSchema> = {
    id: "generate-artifact-sbom",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Generate artifact SBOM",
      summary: "Generates a Syft SPDX or CycloneDX SBOM for one selected target.",
      description: "Inventories one explicit source directory, package, binary, or immutable image; records source/deployed scope and generator version.",
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "network-read"],
      credentials: [],
      requiredTools: ["syft"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("SBOM generation requires workflow runtime context");
      const result = await generateSbom(input, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(SBOM_RESULTS);
      metadata.set(SBOM_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`SBOM generation failed: ${result.summary}`);
      return null;
    },
  };
  const checkContextSchema = z.object({ [SBOM_RESULTS]: z.array(z.unknown()).describe("Results recorded by the SBOM generation action.") })
    .describe("SBOM generation results consumed by the post-execution check.");
  const check: Check<Input, typeof inputSchema, typeof checkContextSchema> = {
    id: "artifact-sbom-generated",
    inputSchema,
    contextSchema: checkContextSchema,
    describe: () => checkMetadata("Artifact SBOM generated", "Requires an SBOM artifact to have been created and validated.", "Fails when SBOM generation did not produce a valid standards-based document."),
    evaluate(_input, context) {
      const values = context[SBOM_RESULTS] as SbomResult[] | undefined;
      const result = values?.at(-1);
      return result?.passed ? true : result?.summary ?? "SBOM generation did not produce a result.";
    },
  };
  return { name: "Generate artifact SBOM", description: "Generate and validate a standards-based SBOM for a selected artifact.", action, postExecutionGate: check };
}
