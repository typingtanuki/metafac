import { z } from "zod";
import { runNugetRestore, type NugetRestoreOptions, type NugetRestoreRuntime } from "../../../integrations/nuget-restore.js";
import type { Action, Step } from "../../types.js";

export const NUGET_RESTORE_RESULTS = "nugetRestoreResults";

const inputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Repository containing the selected .NET project or solution."),
  targetPath: z.string().min(1).describe("Repository-relative .sln, .slnx, .csproj, .fsproj, or .vbproj target."),
  nugetConfigPath: z.string().min(1).describe("Repository-relative NuGet.Config declaring package source mappings and explicit audit sources."),
  requireTrustedSigners: z.boolean().optional().describe("Require NuGet signatureValidationMode=require and checked-in trusted author/repository certificate fingerprints."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Optional command timeout; defaults to five minutes."),
}).describe("Locked .NET restore with explicit source and vulnerability-audit policy, optionally enforcing trusted package signer signatures.");
const contextSchema = z.object({}).describe("NuGet restore does not require prior workflow context.");

export function createNugetRestoreStep(runtime: NugetRestoreRuntime = {}): Step<NugetRestoreOptions> {
  const description = "Restore a selected .NET project or solution in locked mode, enforce explicit NuGet source policy, optionally require trusted package signatures, and report vulnerability audit availability separately.";
  const action: Action<NugetRestoreOptions, typeof inputSchema, typeof contextSchema> = {
    id: "run-nuget-locked-restore",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Run locked NuGet restore",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "network-read"],
      credentials: [],
      requiredTools: ["dotnet"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("NuGet restore requires workflow runtime context to record audit evidence");
      const result = await runNugetRestore(input, runtime);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(NUGET_RESTORE_RESULTS);
      metadata.set(NUGET_RESTORE_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`NuGet restore ${result.outcome}: ${result.summary}`);
      return null;
    },
  };
  return { name: "Run locked NuGet restore", description, action };
}
