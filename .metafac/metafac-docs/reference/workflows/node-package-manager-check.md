---

id: "node-package-manager-check"
title: "Node package manager validation"
revision: 1
trailingNewlines: 1
---

# Node package manager validation

Node projects remain supported by Rust's direct package-manager API. This is not a default workflow: the caller chooses whether and when to execute project scripts. The [Rust source example](../../../examples/node-package-manager.rs) demonstrates package-manager detection without running commands.

```rust
use metafac::node_package_manager::{detect_node_package_manager, PackageManagerDetection};
use std::path::Path;

fn selected_manager() -> Result<Option<&'static str>, String> {
    Ok(match detect_node_package_manager(Path::new("."))? {
        PackageManagerDetection::Detected(manager) => Some(manager.as_str()),
        PackageManagerDetection::Ambiguous | PackageManagerDetection::NotFound => None,
    })
}
```

To run scripts, call `run_node_package_script_system` for each explicitly selected `NodePackageScript` using `NodePackageManagerOptions`. Project scripts are executable code; the caller selects the repository, execution time, and authorization policy.
