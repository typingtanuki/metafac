import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { runContainerCheck, type ContainerProvider, type ContainerRuntime } from "../../src/integrations/container-check.js";
import { createEvidenceManifest } from "../../src/integrations/evidence-manifest.js";
import type { TechnologyCommandRuntime } from "../../src/integrations/technology-commands.js";
import { TECHNOLOGY_COMMAND_EVIDENCE } from "../../src/workflow/metadata.js";
import { createGradleStep } from "../../src/workflow/steps/code/technology-commands.js";
import type { Action, Workflow } from "../../src/workflow/types.js";

export type ArtifactUatOptions = { repositoryPath: string; artifactPath: string; image: string; command: string[]; provider?: ContainerProvider };
const inputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Git repository containing the build."),
  artifactPath: z.string().min(1).describe("Build artifact path relative to the repository or absolute."),
  image: z.string().min(1).describe("Trusted container image for acceptance testing."),
  command: z.array(z.string().min(1)).min(1).describe("Acceptance command; the artifact is available at /workspace/artifact."),
  provider: z.enum(["docker", "podman"]).describe("Container runtime for acceptance testing; defaults to docker.").optional(),
}).describe("Inputs for a caller-owned artifact acceptance workflow.");
const contextSchema = z.object({
  [TECHNOLOGY_COMMAND_EVIDENCE]: z.array(z.object({ sourceFingerprint: z.string(), file: z.string(), args: z.array(z.string()), exitCode: z.number() })).describe("Build evidence from the preceding Gradle task."),
}).describe("Build evidence for the artifact under test.");

export function createArtifactUatWorkflow(task: string, toolVersion: string, buildRuntime: TechnologyCommandRuntime = {}, containerRuntime: ContainerRuntime = {}): Workflow<ArtifactUatOptions> {
  const build = createGradleStep(task, buildRuntime);
  const action: Action<ArtifactUatOptions, typeof inputSchema, typeof contextSchema> = {
    id: "test-built-artifact",
    inputSchema,
    contextSchema,
    describe: () => ({ title: "Test built artifact", summary: "Tests a copied artifact in a container.", description: "Copies the artifact into a temporary workspace and runs a caller-selected acceptance command.", resultSchema: { type: "null" }, effects: ["local-execution", "local-write"], credentials: [], requiredTools: [] }),
    async run(input, context, runtime) {
      if (!runtime) throw new Error("Artifact acceptance requires workflow runtime context");
      const buildEvidence = context[TECHNOLOGY_COMMAND_EVIDENCE].at(-1);
      if (!buildEvidence || buildEvidence.exitCode !== 0) throw new Error("Successful build evidence is required");
      const source = resolve(input.repositoryPath, input.artifactPath);
      const directory = await mkdtemp(join(tmpdir(), "metafac-uat-"));
      try {
        const staged = join(directory, "artifact");
        await copyFile(source, staged);
        const manifest = await createEvidenceManifest(input.repositoryPath, {
          sourceFingerprint: buildEvidence.sourceFingerprint, runId: runtime.workflowContext.id, task,
          tool: { name: "gradle", version: toolVersion }, command: { file: buildEvidence.file, args: buildEvidence.args },
          result: { exitCode: buildEvidence.exitCode }, artifactPaths: [source, staged],
        });
        if (manifest.artifacts[0]!.sha256 !== manifest.artifacts[1]!.sha256) throw new Error("Staged artifact differs from build output");
        const result = await runContainerCheck({ repositoryPath: directory, image: input.image, command: input.command, provider: input.provider ?? "docker" }, containerRuntime);
        const after = await createEvidenceManifest(input.repositoryPath, {
          sourceFingerprint: buildEvidence.sourceFingerprint, runId: runtime.workflowContext.id, task,
          tool: { name: "gradle", version: toolVersion }, command: { file: buildEvidence.file, args: buildEvidence.args },
          result: { exitCode: buildEvidence.exitCode }, artifactPaths: [source, staged],
        });
        if (after.artifacts.some((artifact) => artifact.sha256 !== manifest.artifacts[0]!.sha256)) throw new Error("Artifact changed during acceptance testing");
        runtime.workflowContext.metadata.set("artifactUat", { artifactSha256: manifest.artifacts[0]!.sha256, passed: result.passed, summary: result.summary, outputFile: result.outputFile });
        if (!result.passed) throw new Error(`Artifact acceptance failed: ${result.summary}`);
      } finally { await rm(directory, { recursive: true, force: true }); }
      return null;
    },
  };
  return { name: "Artifact acceptance sample", description: "Build once and run black-box acceptance against a copy of the artifact.", startStep: build.name, steps: [{ ...build, next: "Test built artifact" }, { name: "Test built artifact", description: "Run acceptance checks against the built artifact.", action }] };
}
