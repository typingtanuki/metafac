# Classify run failures for recovery

`classifyRunFailure` maps explicit `AgentFailureError` kinds and `HumanHandoffError` into a category, typed status, and recovery guidance. Unknown errors remain blocked and require inspection; the classifier never marks an ambiguous outcome safe to retry.

```ts
import { classifyRunFailure, HumanHandoffError } from "metafac/workflow/failure-taxonomy";

try {
  await runOperation();
} catch (error) {
  const disposition = classifyRunFailure(error);
  if (disposition.status === "waiting-human") notifyAuthorizedReviewer(disposition);
  else recordFailure(disposition);
}

throw new HumanHandoffError("Production rollout needs operator approval");
```

Mappings are explicit: test failures and malformed output are code failures; missing tools and timeouts are environment blockers; authorization denials are policy blockers; `HumanHandoffError` is a human handoff. Arbitrary exceptions do not get guessed into a retryable category. Guidance is diagnostic, not authorization: hosts must verify provider state and require the appropriate human/policy decision before retrying or mutating.
