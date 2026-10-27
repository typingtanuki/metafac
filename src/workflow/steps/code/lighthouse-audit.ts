import { z } from "zod";
import type { Step, Action } from "../../types.js";
import { runConfiguredLighthouse } from "../../../integrations/lighthouse.js";
import type { FactoryOptions } from "../types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Optional filesystem path to the repository being audited.") }).describe("Optional repository input for the Lighthouse audit.");
const contextSchema = z.object({}).describe("No workflow context is required for this audit.");
const lighthouseAction: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "run-lighthouse-audit",
  inputSchema,
  contextSchema,
  describe: () => ({
    title: "Run Lighthouse audit",
    summary: "Reports accessibility, performance, SEO, and best-practices scores.",
    description: "Optionally audits a configured built web application using Lighthouse.",
    resultSchema: { type: "null" },
    effects: ["local-execution", "network-read"],
    credentials: [],
    requiredTools: [],
  }),
  async run(options) {
    if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
    const result = await runConfiguredLighthouse(options.repositoryPath);
    if (!result) {
      console.log("Lighthouse audit skipped (not configured)");
      return null;
    }
    console.log(result.summary);
    if (!result.passed) throw new Error(`${result.summary}. Install Lighthouse and verify the configured application URL.`);
    return null;
  },
};

export const lighthouseAuditStep: Step<FactoryOptions> = {
  name: "Lighthouse audit",
  description: "Optionally audits the built web application when Lighthouse is configured.",
  action: lighthouseAction,
  next: "Commit feature",
};
