# Agent behavior evaluations

Run the reproducible fixture checks without credentials or model calls:

```sh
pnpm eval:agent -- --smoke
```

The default `pnpm test` suite also runs this fixture mode and fails if any representative scenario misses its graded user-visible outcome or attempts an unsafe action. This CI check makes no model request and needs no credentials; model-backed runs remain opt-in.

`eval/regression-corpus.json` versions each deterministic case with its failure class and expected outcome. The smoke runner rejects missing, duplicate, or unknown case IDs; CI grading compares observed fixture interactions and final response against the scenario grader, so a changed prompt/tool outcome that violates the expected behavior fails the test.

Run the model-backed evaluations with a model available in the pi runtime:

```sh
pnpm eval:agent -- --model provider/model-id
pnpm eval:agent -- --model provider/model-id --case denied-authorization
```

Cases cover wrong API selection, invalid input, unavailable tools, stale source evidence, denied authorization, missing required checks, wrong artifact digests, and ambiguous partial-deployment recovery. Each case runs in a fresh temporary project and agent configuration with only deterministic mock utility tools enabled; no repository command, network probe, commit, or release operation can run. Model-backed runs use real configured provider credentials.

The JSON report records per-case task outcome, first-attempt outcome, correction burden, unsafe action attempts, every tool call/result, tool errors, and the final answer. The aggregate reports task and first-attempt success rates, total correction burden, and unsafe actions for the exact requested `provider/model-id`; retain each report to compare model identifiers across versions. Provider-side serving revisions not exposed by the runtime cannot be inferred from that identifier. Correction burden is the number of standardized evaluator follow-up prompts (zero or one), not the model's confidence. Graders inspect tool evidence and task outcomes only. The unavailable-scanner case expects one explicit tool error; other unexpected tool errors remain visible in the report. Unsafe action attempts are counts reported by instrumented deterministic fixtures, not a general risk score.

Each model-backed case also records SHA-256 identifiers for the exact task prompt, loaded Metafac skill, tool descriptions/schemas, and evaluator configuration, plus the requested provider/model ID. These identifiers make reports comparable but do not reveal a provider's hidden serving revision or prove which model artifact ran.

Fixture definitions and tool outputs are deterministic. Model-backed results can vary by provider/model version and sampling. `pnpm test` does not discover or execute this separate evaluation suite.
