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

The reviewer uses read-only repository tools. The approval step must precede finding creation; without explicit approval, no findings are written. Use only in a trusted repository with a Beads workspace and reviewer model credentials.