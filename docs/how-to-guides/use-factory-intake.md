# Accept factory work intake

`metafac/workflow/intake` normalizes manual, scheduled, and selected GitHub events into durable work items. The API validates the request, invokes a host-owned authorization callback, and only then persists the item. It does not start a workflow or schedule a worker.

## Manual and scheduled requests

Use a stable, unique idempotency key for each logical request. For recurring schedules, include the occurrence identifier, not only the schedule name:

```ts
import { acceptFactoryIntake } from "metafac/workflow/intake";

const result = await acceptFactoryIntake({
  source: "schedule",
  idempotencyKey: "nightly-dependency-review/2026-11-18T02:00:00Z",
  title: "Nightly dependency review",
  request: "Review the configured dependency updates.",
  repository: "acme/service",
}, authorizeExactRequest);

// accepted=false means this delivery was already persisted.
```

Manual input uses `source: "manual"` and a caller-generated request ID as the idempotency key. A duplicate with the same source and key returns the original item only when title, request, repository, and source URL match. Reuse with changed content is rejected.

## GitHub webhook events

`acceptGitHubWebhook` accepts `issues`/`opened` and `issue_comment`/`created` events for PR comments. It uses `X-GitHub-Delivery`'s value as the idempotency key and creates a normalized intake record. It rejects other event/action pairs, malformed payloads, and comments not attached to a pull request.

The library does not host an HTTP endpoint or verify webhook HMAC signatures. The ingress host must verify GitHub's signature against the exact raw request body before calling this function, then authorize the repository, actor, event, and requested work in the callback. The callback must be host-owned policy, not an agent-provided function or value.

```ts
import { acceptGitHubWebhook } from "metafac/workflow/intake";

// Verify the raw webhook signature before parsing or calling this API.
const result = await acceptGitHubWebhook({ eventName, action, deliveryId, payload }, authorizeExactRequest);
```

The intake record is durably written to the work-item store before the function returns. A later caller may dispatch it; this module does not provide queue leases or exactly-once execution. Each event ID maps to a deterministic UUID and duplicate concurrent creates converge on one record. Intake request bodies are untrusted data and may contain sensitive content; enforce input policy before persistence and never include credentials. See the [work-item storage contract](use-work-items.md), [GitHub context guide](use-github-context.md), and [capability index](../reference/capabilities.md).
