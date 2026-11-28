---

id: "use-pull-request-steps"
title: "Use pull-request operations"
revision: 2
trailingNewlines: 1
description: "How-to for Use pull-request operations; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use pull-request operations

The Rust crate provides direct GitHub and GitLab operations in `metafac::pull_requests`. Use `PullRequestOptions` with `PullRequestClient` or `run_pull_request_operation` for `create`, `read`, `checks`, and `merge`. This crate has no pull-request workflow-step adapters: compose operations from a caller-owned workflow if needed.

The `checks` operation binds status to the observed head SHA. Check that the returned checked SHA is still the current head and that every reported check succeeded before an independently authorized merge. GitHub supports create/read/checks/merge; GitLab supports read/checks, but create and merge are unsupported. GitLab requires `repository_id`.

Creation and merge errors distinguish definite launch failures from uncertain mutations through `PullRequestMutationError`; inspect PR state and the intended head before retrying an unknown result. The operation does not automatically retry. Credentials and authorization remain host responsibilities; provider credentials do not themselves authorize a particular mutation.

See the Rust contract in [`metafac::pull_requests`](../../rust/src/pull_requests.rs). The former TypeScript workflow-step imports and their deleted test links are not current Rust APIs.
