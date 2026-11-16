# Bounded adversarial review sample

`.metafac/scripts/adversarial-review-sample.ts` defines a caller-owned workflow, not a package default. It asks injected read-only review callbacks for architecture, security, and test findings against one stable Git working-tree fingerprint. Findings are schema-validated (`id`, category, severity, title, source evidence, recommendation) and retained in review history. Source mutation during any review fails closed.

```ts
import { createAdversarialReviewWorkflow } from "./adversarial-review-sample.js";

const workflow = createAdversarialReviewWorkflow({
  maxReviewAttempts: 3,
  review: reviewWithTheCaller'sSelectedModel,
  rework: applyFindingsWithTheCaller'sDeveloper,
  escalate: handOffToHumanReview,
});
```

The reviewer callback is invoked once per category and attempt; it must be read-only and return an array matching the finding schema. The rework callback receives all current findings and may change source; the next cycle fingerprints and reviews the new tree. `maxReviewAttempts` counts total review cycles (default 3, maximum 10). When findings remain at the limit, the workflow invokes the human-escalation callback and ends with `adversarialReviewEscalated: true` and `adversarialReviewApproved: false` in workflow metadata. Workflow completion in this branch is not approval.

Only a zero-finding result from all three categories reaches the approval terminal node. The sample does not provide model selection, implementation tooling, human notification, release approval, commit, or task tracking. The caller supplies and authorizes those integrations; reviewer callbacks should not mutate source, and human-escalation callbacks must not silently approve findings.
