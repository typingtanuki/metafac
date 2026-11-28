---

id: "use-git-workflow-steps"
title: "Run explicit Git branch and release operations"
revision: 2
trailingNewlines: 1
description: "How-to for Run explicit Git branch and release operations; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run explicit Git branch and release operations

Rust exposes shell-free Git mutations in `metafac::git_workflow`; these are direct operations, not workflow-step adapters. Authorize the repository, branches, source commit, and remote before invoking a mutation.

```rust
use metafac::git_workflow::{create_branch_system, GitWorkflowOptions};
use std::path::PathBuf;

fn main() {
    let options = GitWorkflowOptions {
        repository_path: PathBuf::from("."),
        branch: Some("feature/issue-42".into()),
        base_branch: None,
        remote: None,
        timeout_ms: None,
    };
    let result = create_branch_system(&options).expect("create branch");
    println!("Created {}", result.branch);
}
```

The module also provides `change_branch_system`, `merge_base_branch_system`, `prepare_backport_system`, and `push_system`, plus injectable `CommandRunner` variants for tests and host control. Backporting requires an exact full commit SHA; conflicts are reported and leave the repository in cherry-pick state. A failed push is `PushStatus::Uncertain`, because the remote may have accepted the update before its response was lost. Inspect remote state before retrying. These operations do not authorize their own effects.
