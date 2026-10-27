import { z } from "zod";
import { QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE } from "../metadata.js";
import { workingTreeFingerprint } from "../../integrations/source-snapshot.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";
import type { FactoryOptions } from "../steps/types.js";

const inputSchema = z.object({ repositoryPath: z.string().optional().describe("Repository directory whose current source snapshot is checked.") }).describe("Optional repository path for comparing the working tree with reviewed snapshots.");
const contextSchema = z.object({
  [QUALITY_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the quality reviewer."),
  [REQUEST_REVIEW_SOURCE]: z.string().optional().describe("Source fingerprint approved by the request-compliance reviewer."),
  [VALIDATED_SOURCE]: z.string().optional().describe("Source fingerprint that passed project validation."),
}).describe("Review and validation fingerprints used to verify the current source snapshot.");

export const sourceSnapshotCurrentCheck: Check<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
  id: "source-snapshot-current",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "Verified source snapshot is current",
    "Routes changed source back through review and project checks before commit.",
    "Confirms the current working tree matches the source snapshot approved and validated by both reviews and project checks.",
    ["local-execution"],
  ),
  async evaluate({ repositoryPath }, context) {
    const reviewedAndTested = [context[QUALITY_REVIEW_SOURCE], context[REQUEST_REVIEW_SOURCE], context[VALIDATED_SOURCE]];
    if (!repositoryPath?.trim() || reviewedAndTested.some((value) => typeof value !== "string") ||
        !reviewedAndTested.every((value) => value === reviewedAndTested[0])) {
      return "The source tree has not passed both reviews and project checks at one matching snapshot.";
    }
    return reviewedAndTested[0] === await workingTreeFingerprint(repositoryPath)
      ? true
      : "The source tree changed after review or validation; repeat both reviews and checks before committing.";
  },
};
