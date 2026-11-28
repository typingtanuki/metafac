---

id: "use-factory-intake"
title: "Accept factory work intake"
revision: 2
trailingNewlines: 1
description: "How-to for Accept factory work intake; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Accept factory work intake

`metafac::workflow_intake` exposes direct operations that validate and authorize manual/scheduled requests or authenticated GitHub webhook events before durably creating work items. It does not start workflows, host HTTP transport, or schedule workers. These are direct operations, not workflow-step adapters.

## Manual and scheduled requests

Supply a stable unique idempotency key for each logical request; recurring schedules should include an occurrence identifier. The store and runtime schemas remain caller-owned:

```rust
use metafac::workflow_intake::accept_factory_intake;
use metafac::workflow_work_items::{WorkItemSchemas, WorkItemStore};
use serde_json::json;

let schemas = WorkItemSchemas::new(|inputs| {
    inputs.as_object().map(|_| ()).ok_or_else(|| "inputs must be an object".into())
});
let store = WorkItemStore::new(store_path);
let result = accept_factory_intake(
    &store,
    &schemas,
    &json!({
        "source": "schedule",
        "idempotencyKey": "nightly-review/2026-11-18T02:00:00Z",
        "title": "Nightly dependency review",
        "request": "Review configured dependency updates.",
        "repository": "acme/service"
    }),
    &|_request| Ok(true), // Replace with host-owned authorization policy.
)?;
assert!(result.accepted);
```

Manual input uses `source: "manual"` and a caller-generated request ID as the key. A duplicate source/key returns the existing item only when all request content matches; changed content is rejected.

## GitHub webhook events

For supported `issues`/`opened` and `issue_comment`/`created` (pull-request comments) events, pass the exact raw body and `X-Hub-Signature-256` value. The operation verifies the HMAC-SHA256 signature before parsing/authorization and rejects bodies larger than 2 MiB. It does not implement an HTTP server or transport.

```rust
use metafac::workflow_intake::{accept_github_webhook, GitHubWebhookIntake};

let input = GitHubWebhookIntake {
    event_name: event_name.into(),
    action: action.into(),
    delivery_id: delivery_header.into(),
    raw_body, // Unmodified received bytes
    signature: signature_header.into(),
};
let result = accept_github_webhook(&store, &schemas, &input, webhook_secret, &authorize)?;
```

The delivery header is validated but is not trusted as the idempotency key: the key is derived from the event name, action, and signed raw-body bytes. The host must authorize repository, actor, event, and requested work; callbacks must be host-owned policy, never agent-provided. Intake persists the item before return. It provides neither queue leases nor exactly-once execution. Treat payloads as untrusted and potentially sensitive; see [work-item storage](use-work-items.md).
