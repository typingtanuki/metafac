# Metafac agent usability and pipeline review

**Start with the tool boundary.** A thin MCP host that returns Metafac's real validation results cannot pass the current response schemas. In parallel, fix the first-run path: the recommended local CLI can be an older build, and skills copied into a consumer repository link to docs that `init` does not put there. An agent should be able to establish what it can call, what ran, and what remains blocked without inferring any of those from a successful exit or an empty catalog.

Scope: repository and packaged-consumer onboarding, local and CI checks, tool discovery and MCP, validation and PR evidence, and agent evaluations. This is a baseline review, not a proposal for a default workflow catalog or a packaged execution host. Keep workflow composition and authorization with the caller. Preserve strict schema validation, bounded diagnostic output, and the distinction between observed evidence and permission to act.

## P1 — Fix the path from discovery to a valid tool result

### The validation schemas reject real results — `factory-is0d.5`

**Reproduced.** In a disposable local Git clone without a checked-out project, `runProjectValidations` returned `outcome: "no-checks"`, `checksRun`, `policy`, and source fields. Returning that object from the MCP dispatcher produced `isError: true` with “Tool result does not match the declared schema.” The same happened when returning a real `runUnitTests` result from an injected successful subprocess: it includes `scope: "unit"`.

The closed object schemas in [`tool-contracts.ts`](../../src/integrations/tool-contracts.ts) (lines 82–117) omit those fields; the [adapter](../../src/integrations/mcp-adapter.ts) rejects extra keys before returning the result. The project-validation input accepts only `repositoryPath`; the eval instead teaches a `policy` argument. A host can project results manually, but silently dropping scope and required-check evidence is not a good default. Align the public tool contract with the real results and state whether validation policy is host-fixed or caller-selectable. Require adapter-level tests for both `checks-run` and `no-checks` and for a scoped unit result.

### Tool listing is not host availability — `factory-is0d.4`

**Reproduced.** A dispatcher exercised only for validation listed all 12 tool contracts. [`createMcpToolAdapter`](../../src/integrations/mcp-adapter.ts) uses the static contract map for both listing and name lookup; the supplied dispatcher does not declare the operations it implements. An agent can select an advertised operation that the host cannot perform. Bind discovery and dispatch to the same explicit host-owned subset. An unwired name must never reach authorization or execution; a wired name still requires authorization on every call.

### The recommended CLI can be out of date without saying so — `factory-is0d.1`

**Baseline finding; resolved by the native Rust CLI port (`factory-bdrr.10`).** At review time, `pnpm --dir .metafac exec metafac --help` ran an outdated npm shim and omitted `discover` and `init --check`. The Rust CLI now provides version-plus-binary-hash identity, the complete command list, and capability references through `prime`; the README documents native build and test commands. The npm package no longer exposes the old CLI binary.

Keep plugin discovery informational. Preserve the explicit distinction between installed plugins, host wiring, and authorization; `prime` is context, not a dispatcher.

### Installed guidance is not checked where agents read it — `factory-is0d.2`

**Baseline finding; resolved by the Rust init port (`factory-bdrr.10`).** The packaged skill originally linked to documentation absent from a freshly initialized consumer, and `init --check` did not validate all installed assets. The native [`cli_init.rs`](../../rust/src/cli_init.rs) installs packaged docs and skills with ownership hashes, checks all managed assets without modifying them, and preserves local edits. Rust tests cover missing/current/drifted states and alternate agent files.

The Rust release workflow packages the executable with sibling `docs/` and `agent/skills/` assets, which the CLI resolves at runtime. The npm artifact checker now validates only the TypeScript API package; native CLI behavior is covered by Rust unit tests and cross-platform CI.

## P2 — Make check coverage and gaps visible

### Local success is narrower than CI success — `factory-is0d.3`

At review time, [the local check](../../.metafac/scripts/development-check.ts) ran tests then lint, while [CI](../../.github/workflows/cross-platform.yml) ran additional package/API checks and a built-CLI smoke. The cross-platform workflow now formats, lints, tests, builds, and smoke-tests the Rust CLI on Linux, Windows, and macOS, then runs `pnpm check:ci` for the remaining TypeScript API, package, and docs gates. The [Node package-manager guide](../how-to-guides/use-node-package-manager-steps.md) still uses `initialStep` where [`Workflow`](../../src/workflow/types.ts) requires `startStep`; that unrelated example remains an outstanding finding.

Keep a fast check and provide a distinct CI-equivalent path backed by shared gate definitions. Report what passed, failed, or did not run. Compile supported agent-facing examples or verify their documented snippets against public types; do not count a checked link as a checked example.

### Green fixture smoke does not establish agent behavior — `factory-is0d.6`

[`smokeScenario`](../../eval/agent-behavior.ts) supplies predetermined tool calls and final answers, invokes mock tools directly, and grades the transcript. This tests fixture/grader consistency, not tool selection by an agent. The separate model path creates a real session, but its manually authored tool schemas do not exercise the shipped adapter or contract registry. The mock validation `policy` input is a concrete divergence. [`eval/README.md`](../../eval/README.md) also says both that `pnpm test` runs fixture mode and that it does not execute the separate evaluation suite; name the two paths explicitly.

Keep deterministic CI. Replay representative valid, invalid, and denied requests through shipped contracts with harmless executors, and verify graders reject misleading transcripts. Use the same routing for the corresponding opt-in model cases. Do not report zero fixture unsafe actions as evidence of model safety. This bead depends on `factory-is0d.5`.

### The PR sample leaves the decisive evidence binding to the reader — `factory-is0d.7`

The [shipped template](../../examples/workflows/issue-to-reviewed-pr.ts) sequences validation and review, then applies a caller-supplied `reviewPassed` pre-execution gate. The [guide](../reference/workflows/issue-to-reviewed-pr.md) makes the caller's responsibilities explicit, but shows no binding that proves required checks and review both cover the source being published. The [fixture](../../test/issue-to-reviewed-pr-template.test.ts) tests ordering, synthetic gate denial, cancellation and caller-side authorization denial, not stale or missing evidence. This is a gap in the example, not a claim that the runner grants permission to open a PR.

Show a working binding that rejects missing required checks and source changes after either validation or review. Keep separate host authorization for PR creation. Test all three denial paths without a remote service.

### An interrupted check can erase earlier validation evidence — `factory-is0d.8`

[`runProjectValidations`](../../src/integrations/project-validation.ts) accumulates results in memory. If a later check throws, [`createProjectValidationAction`](../../src/workflow/actions/project-validation.ts) never reaches the evidence append and checkpoint (lines 69–89). A failed step can therefore mean “nothing ran” or “some checks finished,” with no structured record to tell an agent which. Separately, the [run store](../../src/workflow/run-store.ts) accepts `lighthouse` as a category but drops its per-tool detail because its tool allowlist omits `lighthouse`.

Retain bounded per-check evidence for incomplete attempts and distinguish completed, failed, and not-run work. Preserve policy and source identity, but never set `VALIDATED_SOURCE` from incomplete evidence. This is diagnostic evidence, not permission to resume or retry.

## Verification and tracking

Read-only probes compared linked, built, and source CLI behavior, checked managed instruction drift and skill parity, and reproduced both MCP result rejections. The project docs check passed before this report was added. The cross-platform matrix and model-backed evaluation were inspected, not run; no live services or external mutations were exercised.

Beads epic `factory-is0d` owns execution, acceptance, and dependencies. Start with the P1 issues; the P2 gates, sample binding, and evidence retention can proceed independently of the eval dependency described above.
