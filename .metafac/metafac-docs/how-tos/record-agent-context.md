---

id: "record-agent-context"
title: "Record the context supplied to an agent"
revision: 2
trailingNewlines: 1
description: "How-to for Record the context supplied to an agent; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Record the context supplied to an agent

Rust provides explicit-file context snapshots and freshness checks in `metafac::agent_context`. Construct `AgentContextInput` values for the repository-relative paths you intend to record, call `create_agent_context_manifest`, and later pass that manifest to `check_agent_context_freshness`.

```rust
use metafac::agent_context::{
    check_agent_context_freshness, create_agent_context_manifest, AgentContextInput,
};
use std::path::Path;

fn record_context(root: &Path) -> Result<(), String> {
    let inputs = [AgentContextInput {
        path: "src/lib.rs".into(),
        required: Some(true),
    }];
    let manifest = create_agent_context_manifest(root, &inputs)?;
    let freshness = check_agent_context_freshness(root, &manifest)?;
    let _ = freshness;
    Ok(())
}
```

The manifest hashes only explicitly selected, repository-contained regular files and does not retain their contents. Freshness is reported per entry. A fresh result does not establish that the agent read every repository file or that the declared list was complete. Record the manifest alongside prompt, tool, and policy versions and describe review scope honestly.
