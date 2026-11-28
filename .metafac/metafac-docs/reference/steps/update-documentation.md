---

id: "update-documentation"
title: "Update documentation"
revision: 1
trailingNewlines: 1
---

# Update documentation

The former TypeScript Pi-backed documentation-update workflow step is not part of the Rust crate. Rust has no bundled model agent, documentation-edit action, or feature workflow that runs such an action. Applications supply and authorize any documentation agent themselves; see the [Rust workflow contract](../../../rust/src/workflow.rs) for graph composition.
