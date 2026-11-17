import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import { runNpmAuditSignatures, type NpmAuditSignaturesOptions, type NpmAuditSignaturesRuntime } from "../../integrations/npm-audit-signatures.js";
import type { Action } from "../types.js";
import { withStableSource } from "./stable-source.js";

const inputSchema = z.object({
  projectPath: z.string().min(1).describe("Filesystem path to the npm project whose installed packages should be verified."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Command timeout; defaults to five minutes."),
  tailLines: z.number().int().nonnegative().optional().describe("Number of final output lines to show; defaults to 30."),
}).describe("Run npm audit signatures to verify registry package signatures and provenance attestations.");
const contextSchema = z.object({}).describe("No workflow context values are required.");

export function createNpmAuditSignaturesAction(runtime: NpmAuditSignaturesRuntime = {}): Action<NpmAuditSignaturesOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: "run-npm-audit-signatures",
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return {
        title: "Verify npm package signatures",
        summary: "Verify npm registry signatures and provenance attestations for downloaded packages.",
        description: "Runs npm audit signatures using npm's configured registry and trust roots. This verifies package integrity metadata and attestations; it does not report known vulnerabilities or establish an organization-specific signer allowlist.",
        resultSchema: { type: "null" },
        effects: ["local-execution", "local-write", "network-read"],
        credentials: [],
        requiredTools: ["npm"],
      };
    },
    async run(options) {
      const { result } = await withStableSource(options.projectPath, () => runNpmAuditSignatures(options, runtime));
      if (!result.passed) {
        throw new Error(`npm audit signatures failed (exit code ${result.exitCode}${result.timedOut ? ", timed out" : ""}). Full output: ${result.outputFile} (${result.lineCount} lines).`);
      }
      return null;
    },
  };
}
