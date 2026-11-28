---

id: "write-pure-checks"
title: "Write a pure Rust workflow check"
revision: 2
trailingNewlines: 1
description: "How-to for Write a pure Rust workflow check; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Write a pure Rust workflow check

A `WorkflowCheck` is a decision boundary: it evaluates declared JSON input and context and returns `CheckResult`. Keep collection and mutation in separate operations or actions. Use `WorkflowSchema` to declare the fields that a check consumes.

## Keep effects out of checks

Checks should be deterministic and side-effect-free. Do not write files, run mutating commands, prompt, mutate input, or update workflow metadata. Collect required values before the check runs; use an action for result-producing work.

Metafac includes a directly callable disk-space decision helper:

```rust
use metafac::system_resources::{check_minimum_available_disk_space, DiskUsage};
use std::path::PathBuf;

fn main() -> Result<(), String> {
    let usage = DiskUsage {
        path: PathBuf::from("."),
        total_bytes: 100,
        used_bytes: 50,
        available_bytes: 50,
        capacity_percent: 50.0,
    };
    check_minimum_available_disk_space(Some(&usage), 50)?;
    Ok(())
}
```

`get_disk_usage` performs the separate host inspection. The check accepts an optional collected result and minimum byte threshold; missing or invalid data and insufficient capacity return an explanation.

## Compose and test

Attach a `WorkflowCheck` as a pre-execution gate when failure must stop the step, as a switch when only that step should be skipped, or on a branch transition when routing is required. The [workflow example](../../examples/workflows/compose.rs) demonstrates validated graph construction; the [`metafac::workflow` API](../../rust/src/workflow.rs) defines handler and schema contracts.

Test passing, failing, missing, and invalid values without live host state. The Rust unit tests in [`system_resources.rs`](../../rust/src/system_resources.rs) exercise the reusable disk-space decision. Run `cargo test --locked --all-targets`.

The caller remains responsible for operation selection, credentials, authorization, and recovery. Effect metadata describes risk but does not grant permission.
