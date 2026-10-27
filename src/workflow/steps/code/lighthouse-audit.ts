import type { Step } from "../../types.js";
import { runConfiguredLighthouse } from "../../../integrations/lighthouse.js";
import type { FactoryOptions } from "../types.js";

export const lighthouseAuditStep: Step<FactoryOptions> = {
  name: "Lighthouse audit",
  description: "Optionally audits the built web application when Lighthouse is configured.",
  action: {
    name: "Run Lighthouse audit",
    description: "Reports accessibility, performance, SEO, and best-practices scores.",
    async execute(options) {
      if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
      const result = await runConfiguredLighthouse(options.repositoryPath);
      if (!result) {
        console.log("Lighthouse audit skipped (not configured)");
        return;
      }
      console.log(result.summary);
      if (!result.passed) throw new Error(`${result.summary}. Install Lighthouse and verify the configured application URL.`);
    },
  },
  next: "Commit feature",
};
