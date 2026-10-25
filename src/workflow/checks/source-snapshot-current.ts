import type { Check } from "../types.js";
import { QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE } from "../metadata.js";
import type { FactoryOptions } from "../steps/types.js";
import { workingTreeFingerprint } from "../../integrations/source-snapshot.js";

export const sourceSnapshotCurrentCheck: Check<FactoryOptions> = {
  name: "Verified source snapshot is current",
  description: "Routes changed source back through review and project checks before commit.",
  async check({ context, repositoryPath }) {
    const reviewedAndTested = [QUALITY_REVIEW_SOURCE, REQUEST_REVIEW_SOURCE, VALIDATED_SOURCE]
      .map((key) => context.metadata.get(key));
    if (!repositoryPath?.trim() || reviewedAndTested.some((value) => typeof value !== "string") ||
        !reviewedAndTested.every((value) => value === reviewedAndTested[0])) {
      return "The source tree has not passed both reviews and project checks at one matching snapshot.";
    }
    return reviewedAndTested[0] === await workingTreeFingerprint(repositoryPath)
      ? true
      : "The source tree changed after review or validation; repeat both reviews and checks before committing.";
  },
};
