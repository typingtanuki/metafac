---

id: "use-static-analysis"
title: "Run an explicit static analyzer"
revision: 2
trailingNewlines: 1
description: "How-to for Run an explicit static analyzer; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run an explicit static analyzer

The Rust `metafac::static_analysis` module runs a caller-selected analyzer without a shell. It provides no default analyzer, installs no dependencies, and does not select commands for a project.

```rust
use metafac::static_analysis::{run_static_analysis, StaticAnalysisCommand};
use std::path::Path;

fn main() -> Result<(), String> {
    let result = run_static_analysis(
        Path::new("."),
        &StaticAnalysisCommand {
            name: "Clippy".into(),
            file: "cargo".into(),
            args: vec!["clippy".into(), "--all-targets".into(), "--locked".into()],
            timeout_ms: None,
        },
    )?;
    if !result.passed {
        return Err(result.summary);
    }
    Ok(())
}
```

The operation accepts an explicit executable and argument array, uses a two-minute default timeout (maximum five minutes), retains a bounded output tail, and returns a normalized result with log reference. Treat the executable, arguments, repository, and timeout as trusted caller configuration; the process may execute project code or access the network.

## Test

Use `run_static_analysis_with` and an injected `CommandRunner` to test command selection and failure behavior without starting an analyzer. Rust unit tests in [`rust/src/static_analysis.rs`](../../rust/src/static_analysis.rs) cover invocation, output, timeout, and invalid configuration.

Add the operation to a caller-owned workflow only when sequencing is useful. Workflow effect metadata does not authorize execution.
