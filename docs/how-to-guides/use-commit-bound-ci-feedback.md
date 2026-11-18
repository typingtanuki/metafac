# Follow up on CI failures bound to a PR commit

The pull-request client reads check runs for a specific head SHA and rereads the PR head after collection; a changed head or incomplete check list stays pending. `submitCiFailureFollowUp` accepts that status plus the expected SHA. It rejects stale observations before invoking either callback, returns without mutation for passing/pending results, and requires separate host authorization and follow-up creation callbacks for a current failure.

```ts
import { createPullRequestClient } from "metafac/integrations/pull-requests";
import { submitCiFailureFollowUp } from "metafac/workflow/ci-feedback";

const checks = await createPullRequestClient().checks({ repositoryPath, provider: "github", pullRequestId });
const result = await submitCiFailureFollowUp({
  pullRequestId,
  expectedHeadSha: reviewedHeadSha,
  checks,
  title: "Repair failing CI checks",
}, {
  authorize: async (request) => hostPolicyApproves(request),
  createFollowUp: async (request) => taskTracker.create(request),
});
```

Authorization receives the exact pull request ID, checked head SHA, failed check names, title, and description. It must be a fresh host decision for that request; creation is never attempted when stale, pending, successful, or denied. The result is not a retry mechanism, does not rerun CI, and does not grant merge permission. Protect the callback with provider-side idempotency when repeated operator requests must converge.
