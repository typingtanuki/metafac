---

id: "commit-feature"
title: "Commit feature"
revision: 1
trailingNewlines: 1
---

# Commit feature

The former TypeScript commit step and its `commitPaths` workflow-factory option are not part of the Rust crate; there is no packaged feature workflow or commit composition. Rust provides the direct [`commit_reviewed_changes`](../../../rust/src/git_repository.rs) operation, which requires a source fingerprint and can constrain staging to repository-relative paths via `ReviewedCommitOptions::paths`. Without a path scope, it stages all changes and verifies the staged tree against the reviewed fingerprint. The host must authorize the exact mutation scope before calling it.
