import { createNpmAuditSignaturesAction } from "../../actions/npm-audit-signatures.js";
import type { NpmAuditSignaturesOptions, NpmAuditSignaturesRuntime } from "../../../integrations/npm-audit-signatures.js";
import type { Step } from "../../types.js";

export function createNpmAuditSignaturesStep(runtime: NpmAuditSignaturesRuntime = {}): Step<NpmAuditSignaturesOptions> {
  const action = createNpmAuditSignaturesAction(runtime);
  const { title, description } = action.describe();
  return { name: title, description, action };
}
