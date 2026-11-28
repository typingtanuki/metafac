---

id: "run-bug-reproduction"
title: "Reproduce a reported bug before implementation"
revision: 2
trailingNewlines: 1
description: "How-to for Reproduce a reported bug before implementation; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Reproduce a reported bug before implementation

Rust exports `metafac::bug_reproduction::run_bug_reproduction` with an injected `CommandRunner`, and `run_bug_reproduction_system` for the host's shell-free system runner. `BugReproductionOptions` binds an authored repository-contained probe, executable and argument vector, expected failure substring, and optional timeout to the working-tree fingerprint. The result includes outcome, probe SHA-256, source fingerprint/stability, execution metadata, and review requirement.

```rust
use metafac::bug_reproduction::{
    run_bug_reproduction, BugReproductionOptions,
};
use metafac::command_output::SystemCommandRunner;
use std::path::PathBuf;

fn reproduce() -> Result<(), String> {
    let options = BugReproductionOptions {
        repository_path: PathBuf::from("."),
        probe_path: PathBuf::from("tests/reproduction.rs"),
        executable: "cargo".into(),
        args: vec!["test".into(), "--test".into(), "reproduction".into()],
        expected_failure: "expected failure signature".into(),
        timeout_ms: None,
    };
    let result = run_bug_reproduction(&options, &SystemCommandRunner)?;
    let _ = result;
    Ok(())
}
```

The API runs without a shell, captures bounded output, snapshots the probe and source, and reports `Reproduced`, `NotReproduced`, `Blocked`, or `Invalidated`; it does not make arbitrary project execution safe. The caller must authorize the command/environment and supply an isolated workspace for untrusted code, then review and retain relevant evidence. A nonzero exit alone is not proof; the expected failure signature and stable snapshots matter.
