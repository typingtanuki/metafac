# Agent behavior evaluations

Run the deterministic Rust-native fixture and grader checks without credentials or model calls:

```sh
cargo test --locked --test agent_behavior
```

`pnpm check:fast` and `pnpm check:ci` run this Rust test target as a separately named gate. It validates the deterministic fixture/grader cases against `eval/regression-corpus.json`; it makes no model request and needs no credentials. This verifies fixture outputs, contract validation, adapter routing/authorization, and grader decisions only—it does not exercise an agent/model's ability to choose tools or produce responses. Model-backed evaluations remain opt-in.

The Rust integration test rejects missing, duplicate, or unknown corpus IDs and unhandled negative transcripts. Required-validation and denied-authorization cases exercise the Rust public agent-tool contracts through the shipped MCP adapter with harmless injected dispatchers; no repository command, network request, or external process runs.

Run the model-backed evaluations with a model available in the pi runtime:

```sh
pnpm eval:agent -- --model provider/model-id
pnpm eval:agent -- --model provider/model-id --case denied-authorization
```

Cases cover wrong API selection, invalid input, unavailable tools, stale source evidence, denied authorization, missing required checks, wrong artifact digests, and ambiguous partial-deployment recovery. Each model-backed case runs in a fresh temporary project and agent configuration with deterministic tool execution fixtures; validation and denied-authorization tools use the shipped MCP adapter and published input/result schemas. No repository command, network probe, commit, or release operation can run. Model-backed runs make real requests with configured provider credentials.

The JSON report records per-case task outcome, first-attempt outcome, correction burden, unsafe action attempts, tool routing (`shipped-mcp-adapter` or `scenario-fixture`), every tool call/result, tool errors, and the final answer. The aggregate reports task and first-attempt success rates, total correction burden, and unsafe actions for the exact requested `provider/model-id`; retain each report to compare model identifiers across versions. Provider-side serving revisions not exposed by the runtime cannot be inferred from that identifier. Correction burden is the number of standardized evaluator follow-up prompts (zero or one), not the model's confidence. Graders inspect tool evidence and task outcomes only. The unavailable-scanner case expects one explicit tool error; other unexpected tool errors remain visible in the report. Unsafe action attempts are counts reported by instrumented deterministic fixtures, not a general risk score.

Each model-backed case also records SHA-256 identifiers for the exact task prompt, loaded Metafac skill, tool descriptions/schemas, and evaluator configuration, plus the requested provider/model ID. These identifiers make reports comparable but do not reveal a provider's hidden serving revision or prove which model artifact ran.

Fixture definitions and tool outputs are deterministic. `pnpm test` runs unit/integration tests; `pnpm check:fast` and `pnpm check:ci` additionally run the Rust-native fixture/grader gate. Model-backed results can vary by provider/model version and sampling; the separate model suite is not run by CI.
