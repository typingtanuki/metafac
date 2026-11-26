# Agent behavior evaluations

Run the deterministic Rust-native fixture and grader test without credentials or model calls:

```sh
cargo test --locked --test agent_behavior
```

The test validates fixture/grader cases against `eval/regression-corpus.json`. It exercises fixture outputs, contract validation, adapter routing/authorization, and grader decisions; it does not exercise an agent/model's ability to choose tools or produce responses. Missing, duplicate, or unknown corpus IDs and unhandled negative transcripts are rejected.

The required-validation and denied-authorization cases exercise the Rust public agent-tool contracts through the shipped MCP adapter with harmless injected dispatchers. They run no repository command, network request, or external process.

Model-backed evaluation commands and JavaScript evaluation tooling are not part of this Rust-only repository interface. Model-driven behavior must be evaluated by a separately configured host/runtime; results from such a host are outside this fixture test.
