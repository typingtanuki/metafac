---

id: "bind-delivery-to-source-snapshot"
title: "Bind validation and delivery to one source snapshot"
revision: 2
trailingNewlines: 1
description: "How-to for Bind validation and delivery to one source snapshot; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Bind validation and delivery to one source snapshot

Call `metafac::source_snapshot::working_tree_fingerprint(repository_path: &Path) -> Result<String, String>` to bind checks and artifacts to the current Git commit plus all Git-stageable working-tree content. The returned `HEAD:tree` value includes staged, unstaged, and untracked non-ignored files; the function uses a temporary index and preserves the caller's real staging state.

The Rust release-manifest module is separate; use its Rust API to bind release evidence and reject source drift. Other modules may consume snapshot evidence, but callers must not assume they automatically invalidate stale results.

There is no TypeScript import or sample for this operation in the current library. Rust callers use `metafac::source_snapshot` directly and compare a fresh snapshot before delivery; consult the module's Rust exports for exact signatures.

Snapshots are evidence of source identity, not authorization. A matching snapshot does not authorize commit, publication, promotion, or deployment. The old links pointed to deleted TypeScript tests and have been removed.
