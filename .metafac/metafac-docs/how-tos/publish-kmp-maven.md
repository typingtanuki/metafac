---

id: "publish-kmp-maven"
title: "Plan and publish selected KMP Maven publications"
revision: 2
trailingNewlines: 1
description: "How-to for Plan and publish selected KMP Maven publications; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Plan and publish selected KMP Maven publications

The Rust crate provides guarded direct operations in `metafac::kmp_publications`: `plan_kmp_maven_publications` and `publish_kmp_maven_publications`. This module does not provide a workflow-step adapter.

Planning takes a repository `&Path`, exact HTTPS destination, explicitly selected fully qualified Maven publication task names, optional timeout, and a `CommandRunner`. It runs the selected Gradle tasks with `--dry-run`, checks the publication task graph and exact destination, and returns a `KmpMavenPublicationPlan` bound to the working-tree fingerprint. Project configuration and plugins still execute during a dry run; this is not a sandbox.

Publishing requires that successful plan, explicit credential bindings, a host destination-authorization callback, a host secret-provider callback, and a command runner that receives the authorized environment bindings. Recheck the exact repository, destination, tasks, and source when authorizing. Keep credentials in the host and never put values in task arguments or workflow metadata.

The result distinguishes `Succeeded`, `Failed`, and `Unknown`. A timeout, nonzero exit, or source change can leave remote state uncertain; inspect the exact repository/package/version before any separately authorized retry. There is no automatic retry or rollback.

For exact Rust types and behavior, see [`metafac::kmp_publications`](../../rust/src/kmp_publications.rs). For related secret-command facilities, see [`metafac::command_output`](../../rust/src/command_output.rs).
