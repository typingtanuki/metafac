---

id: "use-task-tracker-steps"
title: "Use task-tracker operations"
revision: 2
trailingNewlines: 1
description: "How-to for Use task-tracker operations; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use task-tracker operations

Rust provides direct task-tracker operations through `metafac::task_tracker::run_task_tracker_operation` (create, read, or close) and `TaskTrackerOptions`. Providers are Beads, GitHub Projects, and Jira. Rust has no task-tracker workflow-step adapters; invoke the operation from caller-owned workflow composition if needed.

Provider selection uses `.software-factory.json` first, then a local `.beads/` workspace, then complete Jira environment configuration. Configure explicitly with the options when overriding detection. `create` and `close` mutate the selected tracker; authorize the target workspace/project and exact change before invoking them. Provider credentials do not constitute caller authorization.

Beads requires the `bd` CLI in the target repository. GitHub Projects requires `GH_TOKEN` or `GITHUB_TOKEN`. Jira uses operator-controlled `JIRA_URL`, `JIRA_PROJECT`, `JIRA_EMAIL`, and `JIRA_API_TOKEN`; redirects are rejected and repository configuration cannot redirect credentials to an untrusted origin.

Stable external references support recovery across providers. Preserve them and confirm current tracker state before repeating side effects. See [`metafac::task_tracker`](../../rust/src/task_tracker.rs). The previous TypeScript test link points to a removed test and is not applicable to Rust.
