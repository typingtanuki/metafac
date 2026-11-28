---

id: "use-node-package-manager-steps"
title: "Use Rust Node package-manager operations"
revision: 2
trailingNewlines: 1
description: "How-to for Use Rust Node package-manager operations; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use Rust Node package-manager operations

The Rust crate detects a Node package manager from `package.json` or root lockfiles and can run an explicitly selected `test`, `build`, or `lint` script. Detection does not install dependencies or execute scripts.

```rust
use metafac::node_package_manager::{
    detect_node_package_manager, run_node_package_script_system,
    NodePackageManagerOptions, NodePackageScript, PackageManagerDetection,
};
use std::path::Path;

fn main() -> Result<(), String> {
    let manager = match detect_node_package_manager(Path::new("."))? {
        PackageManagerDetection::Detected(manager) => manager,
        PackageManagerDetection::Ambiguous => {
            return Err("Choose a package manager explicitly".into());
        }
        PackageManagerDetection::NotFound => return Err("No package manager detected".into()),
    };
    let result = run_node_package_script_system(
        manager,
        NodePackageScript::Test,
        &NodePackageManagerOptions {
            project_path: ".".into(),
            tail_lines: Some(30),
        },
    )?;
    if result.exit_code != 0 {
        return Err(format!(
            "Test script failed; full output: {}",
            result.output_file.display()
        ));
    }
    Ok(())
}
```

Explicit `packageManager` metadata takes precedence over lockfiles. Conflicting lockfiles return `Ambiguous`; callers should not guess. The operation passes an explicit script to the selected package manager, retains bounded output, and reports the full-log path and exit code. Scripts are executable project code and may have arbitrary side effects; authorize execution and choose the project directory deliberately.

Use the injectable `run_node_package_script` with a `CommandRunner` in tests. The [Rust example](../../examples/node-package-manager.rs) demonstrates detection without running a script. See the [command logging guide](run-logged-command.md) for retained-output behavior.
