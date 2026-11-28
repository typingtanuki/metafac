---

id: "use-commit-bound-ci-feedback"
title: "Follow up on CI failures bound to a PR commit"
revision: 2
trailingNewlines: 1
description: "How-to for Follow up on CI failures bound to a PR commit; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Follow up on CI failures bound to a PR commit

`metafac::workflow_ci_feedback::submit_ci_failure_follow_up` accepts a caller-collected `CiStatusSnapshot` plus the expected PR head SHA. It returns `Stale` unless both the SHA checked and current head in the snapshot equal that expected SHA. Pending and non-failing snapshots do not create follow-up work. A current failure requires separate host authorization and creation callbacks; the operation does not fetch CI status, rerun CI, or merge the PR.

```rust
use metafac::workflow_ci_feedback::{
    submit_ci_failure_follow_up, CiFollowUpInput, CiFollowUpRuntime,
};

let result = submit_ci_failure_follow_up(
    &CiFollowUpInput {
        pull_request_id,
        expected_head_sha: reviewed_head_sha,
        checks: status_snapshot,
        title: "Repair failing CI checks".to_owned(),
    },
    &CiFollowUpRuntime {
        authorize: Some(&authorize_follow_up),
        create_follow_up: Some(&create_follow_up),
    },
)?;
```

The authorization callback and follow-up creation callback are independent host operations. Authorization receives the request bound to the exact expected head, including the failed check names and proposed text; creation is never attempted for stale, pending, passing, or denied results. The caller must obtain a fresh status snapshot from a trusted source and authorize follow-up creation separately. This is not a retry mechanism and does not grant merge permission. For workflow composition, call the operation from a caller-owned `WorkflowAction`, or expose its result through a caller-owned `WorkflowCheck`; the Rust crate supplies no step adapter.
