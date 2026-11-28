---

id: "use-github-context"
title: "Read bounded GitHub context"
revision: 2
trailingNewlines: 1
description: "How-to for Read bounded GitHub context; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Read bounded GitHub context

Rust callers use `metafac::github_context` for bounded GitHub issue, pull-request, review-comment, and failed Actions-run reads. This is a Rust module API, not the removed `createGitHubContextClient` integration; consult its Rust exports for the available operations and signatures.

These operations use the authenticated `gh` CLI and explicit repository context. Revision-bound reads must reject stale or mismatched evidence; inspect the module contract for exact bounds and fields rather than relying on the removed TypeScript sample.

These are network reads, not authorization grants. The caller remains responsible for repository access and whether issue text, comments, or logs may be supplied to a model. The old `test/*.ts` link referred to a deleted test.
