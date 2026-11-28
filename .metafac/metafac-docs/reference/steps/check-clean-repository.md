---

id: "check-clean-repository"
title: "Clean-repository gate"
revision: 1
trailingNewlines: 1
---

# Clean-repository gate

This former TypeScript workflow step has no Rust step adapter or packaged feature workflow. The direct Rust API [`check_git_repository`](../../../rust/src/git_repository.rs) verifies a checkout and, with `require_clean: true`, rejects an unclean worktree. Callers compose the check and decide how its result gates their own pipeline.
