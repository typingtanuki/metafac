import { z } from "zod";
import {
  packDotnetProject,
  publishDotnetProject,
  type DotnetArtifactRuntime,
  type DotnetPackOptions,
  type DotnetPublishOptions,
} from "../../../integrations/dotnet-artifacts.js";
import type { Action, Step } from "../../types.js";

export const DOTNET_ARTIFACT_RESULTS = "dotnetArtifactResults";

const packInputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Git repository containing the selected .NET project."),
  targetPath: z.string().min(1).describe("Repository-relative .csproj, .fsproj, or .vbproj file."),
  outputPath: z.string().min(1).describe("New or empty repository-relative output directory."),
  configuration: z.string().min(1).optional().describe("MSBuild configuration; defaults to Release."),
  targetFramework: z.string().min(1).optional().describe("Optional framework override; by default all project target frameworks are packed."),
  runtimeIdentifier: z.string().min(1).optional().describe("Optional RID for package restore/build."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Command timeout; defaults to five minutes."),
}).describe("Pack a selected .NET project and inspect each generated NuGet package.");

const publishInputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Git repository containing the selected .NET project."),
  targetPath: z.string().min(1).describe("Repository-relative .csproj, .fsproj, or .vbproj file."),
  outputPath: z.string().min(1).describe("New or empty repository-relative publish directory."),
  configuration: z.string().min(1).optional().describe("MSBuild configuration; defaults to Release."),
  targetFramework: z.string().min(1).describe("Required target framework for the local publish output."),
  runtimeIdentifier: z.string().min(1).optional().describe("Optional target runtime identifier."),
  selfContained: z.boolean().optional().describe("Include the .NET runtime; defaults to framework-dependent output."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Command timeout; defaults to five minutes."),
}).describe("Publish a selected .NET project to a local directory and hash all output files.");

const contextSchema = z.object({}).describe(".NET artifact operations do not require prior workflow context.");

function createAction<T extends DotnetPackOptions | DotnetPublishOptions>(
  kind: "pack" | "publish",
  runtime: DotnetArtifactRuntime,
): Step<T> {
  const name = kind === "pack" ? "Pack .NET project" : "Publish .NET project";
  const description = kind === "pack"
    ? "Run dotnet pack for one project, inspect .nupkg contents, and record every package digest and target framework."
    : "Run dotnet publish for one explicit target framework/RID configuration and record output file digests.";
  const inputSchema = kind === "pack" ? packInputSchema : publishInputSchema;
  const action: Action<T, typeof inputSchema, typeof contextSchema> = {
    id: kind === "pack" ? "pack-dotnet-project" : "publish-dotnet-project",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: name,
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "network-read"],
      credentials: [],
      requiredTools: ["dotnet"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error(`${name} requires workflow runtime context to record artifact evidence`);
      const result = kind === "pack"
        ? await packDotnetProject(input as DotnetPackOptions, runtime)
        : await publishDotnetProject(input as DotnetPublishOptions, runtime);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(DOTNET_ARTIFACT_RESULTS);
      metadata.set(DOTNET_ARTIFACT_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`.NET ${kind} ${result.outcome}: ${result.summary}`);
      return null;
    },
  };
  return { name, description, action };
}

export function createDotnetPackStep(runtime: DotnetArtifactRuntime = {}): Step<DotnetPackOptions> {
  return createAction("pack", runtime);
}

export function createDotnetPublishStep(runtime: DotnetArtifactRuntime = {}): Step<DotnetPublishOptions> {
  return createAction("publish", runtime);
}

export function createDotnetArtifactSteps(runtime: DotnetArtifactRuntime = {}): Step<DotnetPackOptions | DotnetPublishOptions>[] {
  return [createDotnetPackStep(runtime), createDotnetPublishStep(runtime)];
}
