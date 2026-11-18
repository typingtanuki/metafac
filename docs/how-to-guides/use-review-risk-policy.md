# Choose review depth from change risk

`classifyReviewRisk` from `metafac/workflow/review-risk` scores repository-relative changed paths against explicit API, dependency, security, and release patterns. It returns matched categories, explanations, score, and a review-depth label; configurable thresholds select `elevated` and `deep` review. It never authorizes merge or substitutes for review.

```ts
import { classifyReviewRisk } from "metafac/workflow/review-risk";

const risk = classifyReviewRisk(changedFiles, { elevatedAt: 2, deepAt: 5 });
if (risk.depth === "deep") requestIndependentSecurityAndReleaseReview(risk.explanations);
```

The classifier only sees the paths supplied by the caller. It cannot prove the diff is complete, assess semantic impact, or infer risk hidden in generated code or changed behavior. Keep thresholds in reviewed host policy, combine the result with manual evidence, and never map any risk score to merge permission. Empty or unmatched paths receive standard review; malformed or absolute paths and invalid threshold ordering are rejected.

The defaults assign two points each to API and dependency changes, three each to security and release paths; `elevatedAt` defaults to 2 and `deepAt` to 5. Categories are counted once per change set, with fixed explanations for auditability. Adjust path classification only alongside representative tests.
