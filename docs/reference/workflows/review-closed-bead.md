# Closed-bead review workflow sample

This package has no built-in workflows. Compose the review graph in the caller's repository from the exported reusable steps:

```ts
import type { Workflow } from "metafac/workflow/types";
import type { ReviewBeadOptions } from "metafac/workflow/review-bead-types";
import {
  approveFindingsStep,
  createFindingBeadsStep,
  reviewImplementationStep,
  reviewRepositoryStep,
  selectClosedBeadStep,
  selectReviewModelStep,
} from "metafac/workflow/steps/code/review-closed-bead";

export const workflow: Workflow<ReviewBeadOptions> = {
  name: "Review closed feature bead",
  description: "Compare a repository's implementation with a closed bead and propose concrete gaps.",
  startStep: "Choose repository",
  steps: [
    reviewRepositoryStep,
    selectClosedBeadStep,
    selectReviewModelStep,
    reviewImplementationStep,
    approveFindingsStep,
    createFindingBeadsStep,
  ],
};
```

The reviewer uses read-only repository tools. The sample requires a trusted repository, Beads workspace, and reviewer model credentials.

## Mutation scope and caller authorization

Repository review is read-only. `approveFindingsStep` is the explicit operator approval gate; declining it or having no findings skips creation. Approval applies only to the displayed findings, not to other repository or remote changes.

`createFindingBeadsStep` writes persistent issue records and `discovered-from` links in the selected local Beads workspace. It may reuse existing findings or ask whether a new finding duplicates a linked issue; successful creations/recoveries are checkpointed, but a later failure does not roll back earlier writes. The caller must authorize the workspace and issue creation before running the sample. It does not commit source changes, push, or create a pull request.