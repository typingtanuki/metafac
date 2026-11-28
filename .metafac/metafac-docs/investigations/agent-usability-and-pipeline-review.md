# Metafac agent usability and pipeline review

**Historical baseline review.** This report records issues found against an earlier TypeScript implementation; its findings and proposed actions are not descriptions of the current Rust code. Use the Rust module references below for current contracts.

Scope: repository and packaged-consumer onboarding, local and CI checks, tool discovery and MCP, validation and PR evidence, and agent evaluations. This is a baseline review, not a proposal for a default workflow catalog or a packaged execution host. Keep workflow composition and authorization with the caller. Preserve strict schema validation, bounded diagnostic output, and the distinction between observed evidence and permission to act.

## P1 — Fix the path from discovery to a valid tool result

### The validation schemas reject real results — `factory-is0d.5`

**Reproduced.** In a disposable local Git clone without a checked-out project, `runProjectValidations` returned `outcome: "no-checks"`, `checksRun`, `policy`, and source fields. Returning that object from the MCP dispatcher produced `isError: true` with “Tool result does not match the declared schema.” The same happened when returning a real `runUnitTests` result from an injected successful subprocess: it includes `scope: "unit"`.

At the time of review, the TypeScript MCP schemas omitted fields returned by validation and unit-test operations. The current Rust contracts are defined in [`agent_tools.rs`](../../rust/src/agent_tools.rs) and [`mcp_adapter.rs`](../../rust/src/mcp_adapter.rs); those modules, not the old package sources, are authoritative for current behavior.

### Tool listing is not host availability — `factory-is0d.4`

At the time of review, the TypeScript adapter could advertise operations not implemented by its supplied dispatcher. The current Rust adapter and selected contracts are documented in [`mcp_adapter.rs`](../../rust/src/mcp_adapter.rs) and [`agent_tools.rs`](../../rust/src/agent_tools.rs). A host still owns the available-tool set, dispatch, and per-call authorization.

### The recommended CLI can be out of date without saying so — `factory-is0d.1`

**Baseline finding; resolved by the native Rust CLI port (`factory-bdrr.10`).** At review time, `pnpm --dir .metafac exec metafac --help` ran an outdated npm shim and omitted `discover` and `init --check`. The Rust CLI now provides version-plus-binary-hash identity, the complete command list, and capability references through `prime`; the README documents native build and test commands. The npm package no longer exposes the old CLI binary.

Keep plugin discovery informational. Preserve the explicit distinction between installed plugins, host wiring, and authorization; `prime` is context, not a dispatcher.

### Installed guidance is not checked where agents read it — `factory-is0d.2`

**Baseline finding; resolved by the Rust init port (`factory-bdrr.10`).** The packaged skill originally linked to documentation absent from a freshly initialized consumer, and `init --check` did not validate all installed assets. The native [`cli_init.rs`](../../rust/src/cli_init.rs) installs packaged docs and skills with ownership hashes, checks all managed assets without modifying them, and preserves local edits. Rust tests cover missing/current/drifted states and alternate agent files.

The Rust release workflow packages the executable with sibling `docs/` and `agent/skills/` assets, which the CLI resolves at runtime. The JavaScript plugin API is a separate hosted contract; native CLI behavior is implemented in Rust.

## P2 — Make check coverage and gaps visible

### Local success is narrower than CI success — `factory-is0d.3`

At the time of review, local TypeScript and CI checks covered different sets of gates. Current development and cross-platform verification are Rust-oriented; this documentation does not define pnpm gates for the root library. Workflow graph contracts live in [`workflow.rs`](../../rust/src/workflow.rs), and the Node package-manager guide describes Rust operations rather than TypeScript adapters.

Keep a fast check and provide a distinct CI-equivalent path backed by shared gate definitions. Report what passed, failed, or did not run. Compile supported agent-facing examples or verify their documented snippets against public types; do not count a checked link as a checked example.

### Green fixture smoke does not establish agent behavior — `factory-is0d.6`

At the time of review, the TypeScript fixture harness supplied predetermined calls and did not establish agent tool-selection behavior. The current [`eval/README.md`](../../eval/README.md) documents the Rust deterministic fixture/grader test and clearly distinguishes it from any model-driven evaluation hosted elsewhere.

Keep deterministic CI. Replay representative valid, invalid, and denied requests through shipped contracts with harmless executors, and verify graders reject misleading transcripts. Use the same routing for the corresponding opt-in model cases. Do not report zero fixture unsafe actions as evidence of model safety. This bead depends on `factory-is0d.5`.

### PR evidence is source-bound, but caller claims still need end-to-end validation — `factory-is0d.7`

The Rust [caller-owned sample](../../examples/workflows/issue-to-reviewed-pr.rs) now adds a final pre-PR gate requiring all declared checks to pass and validation plus both review fingerprints to match the current source. Its [Rust tests](../../rust/tests/issue_to_reviewed_pr.rs) cover missing/failed checks, unstable validation, missing review fingerprints, and stale source without a remote service. The evidence remains caller-supplied; the gate does not prove checks/reviews occurred or authorize publication.

Remaining gap: test the configured workflow through the runner with injected action/check handlers, while keeping host-owned authorization separate from the `RemoteWrite` effect declaration.

### An interrupted check can erase earlier validation evidence — `factory-is0d.8`

This was a finding against the earlier TypeScript validation and run-store implementation. The current Rust contracts are in [`project_validation.rs`](../../rust/src/project_validation.rs) and [`workflow_run_store.rs`](../../rust/src/workflow_run_store.rs); consult those modules for their present evidence and persistence behavior.

Retain bounded per-check evidence for incomplete attempts and distinguish completed, failed, and not-run work. Preserve policy and source identity, but never set `VALIDATED_SOURCE` from incomplete evidence. This is diagnostic evidence, not permission to resume or retry.

## Verification and tracking

Read-only probes compared linked, built, and source CLI behavior, checked managed instruction drift and skill parity, and reproduced both MCP result rejections. The project docs check passed before this report was added. The cross-platform matrix and model-backed evaluation were inspected, not run; no live services or external mutations were exercised.

Beads epic `factory-is0d` owns execution, acceptance, and dependencies. Start with the P1 issues; the P2 gates, sample binding, and evidence retention can proceed independently of the eval dependency described above.
