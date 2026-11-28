---

id: "workflows"
title: "Repository software-factory workflow samples"
revision: 13
trailingNewlines: 0
description: "Introduces caller-owned workflow examples as building blocks for repository-specific, team-shared software factories; clarifies that the CLI has no default factory catalog or runner."
quadrant: reference
---

# Repository software-factory workflow samples

A software factory is a repository-owned, version-controlled pipeline for recurring agent and team work. It fixes supported operations, arguments, gates, and result handling so the same task follows the same path and produces concise, reviewable outcomes.

Metafac is the meta-factory: the Rust operations, graph contracts, and agent guidance are building blocks for those repository-specific pipelines. The samples below show composition patterns; they are not ready-made factories or a default catalog. A production factory belongs in its target repository, where the team can review, test, and share its policy. The host selects when to run it and authorizes consequential effects.
