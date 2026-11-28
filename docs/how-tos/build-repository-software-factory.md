---

id: "build-repository-software-factory"
title: "Build a repository software factory"
revision: 1
trailingNewlines: 0
description: "Guides an AI agent through inspecting a repository, selecting bounded Metafac operations, composing a version-controlled factory pipeline, and sharing it with the team."
quadrant: how_to
---

# Build a repository software factory

Use this guide when a repository needs a standard path for agents to build, test, lint, review, or validate changes. A software factory is project-owned pipeline code and policy, checked into version control so agents and teammates use the same operations and gates. Metafac is the meta-factory: it supplies Rust operations, a graph runner, and agent-authoring rules for constructing that pipeline.

## 1. Inspect the repository's real process

Read repository instructions, manifests, CI workflows, and existing scripts. Record the checks that actually define project success, their prerequisites, and the way failures are currently diagnosed. Do not replace a working team contract with a new set of guessed commands.

## 2. Select the narrowest building blocks

Use the [capability index](../reference/capabilities.md) to find Metafac operations for recurring work. Prefer a focused wrapper when it limits command choice, arguments, time, and output better than an open-ended CLI. For uncovered operations, use the native tool as an explicit fallback and capture its exact intended invocation in the factory rather than asking each agent to improvise flags.

## 3. Define one stable pipeline contract

Give the factory named stages, narrow inputs, explicit pass/fail gates, and a concise result that tells an agent what passed, failed, or could not run. Keep verbose output in a retained log when supported. Make defaults and optional checks visible; do not silently skip missing tools or reinterpret a command failure as success.

Keep secrets in host-owned providers. Separate read-only checks from mutations, declare expected effects, and require host authorization for consequential operations. Set bounded timeouts and define how to inspect uncertain external outcomes before retrying.

## 4. Compose, test, and version it

Follow [the Rust workflow composition guide](compose-workflows.md) and start from the [compile-checked graph example](../../examples/workflows/compose.rs). Put the graph, its fixed command policy, and tests in `.metafac/` or another project-owned source location. Test normal, failed, unavailable-tool, and relevant partial-effect cases with injected operations and temporary repositories.

Review pipeline changes with ordinary project changes and run the same required gates in CI. This is how a pipeline becomes a shared team contract rather than prompt-local instructions.

## Current implementation boundary

Metafac supplies reusable operations and a caller-owned Rust graph runner. The `metafac` CLI does not currently inspect a repository, generate its pipeline, or provide a universal factory-run command; `metafac init` installs documentation and skills but creates no pipeline. The target project's application or agent host must compile/integrate and select the graph. Use the factory references as patterns, not as prebuilt project-specific workflows.
