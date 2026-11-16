import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import { runNodePackageScript, type NodePackageManager, type NodePackageManagerOptions, type NodePackageManagerRuntime, type NodePackageScript } from "../../integrations/node-package-manager.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";

const inputSchema = z.object({
  projectPath: z.string().min(1).describe("Filesystem path to the Node project whose package script should run."),
  tailLines: z.number().int().nonnegative().optional().describe("Number of final output lines to show; defaults to 30."),
}).describe("Options for running a Node package manager script.");
const contextSchema = z.object({}).describe("No workflow context values are required.");

const titles: Record<NodePackageScript, string> = { test: "Run tests", build: "Run build", lint: "Run lint" };

export function createNodePackageManagerAction(
  packageManager: NodePackageManager,
  script: NodePackageScript,
  runtime: NodePackageManagerRuntime = {},
): Action<NodePackageManagerOptions, typeof inputSchema, typeof contextSchema> {
  const title = `${titles[script]} with ${packageManager}`;
  return {
    id: `run-${packageManager}-${script}`,
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return {
        title,
        summary: `Runs the ${script} script using ${packageManager}.`,
        description: `Runs the project's ${script} script, displays a bounded output tail, and retains the full output log. A nonzero exit code fails the action.`,
        resultSchema: { type: "null" },
        effects: ["local-execution", "local-write"],
        credentials: [],
        requiredTools: [],
      };
    },
    async run(options) {
      const { result } = await withStableSource(options.projectPath, () => runNodePackageScript(packageManager, script, options, runtime));
      if (result.exitCode !== 0) {
        throw new Error(`${packageManager} ${script} failed (exit code ${result.exitCode}). Full output: ${result.outputFile} (${result.lineCount} lines).`);
      }
      return null;
    },
  };
}
