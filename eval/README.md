# Agent behavior evaluations

Run the reproducible fixture checks without credentials or model calls:

```sh
pnpm eval:agent -- --smoke
```

Run the model-backed evaluations with a model available in the pi runtime:

```sh
pnpm eval:agent -- --model provider/model-id
pnpm eval:agent -- --model provider/model-id --case denied-authorization
```

Cases cover wrong API selection, invalid input, unavailable tools, source changes during review, denied mutation authorization, and missing required checks. Each case runs in a fresh temporary project and agent configuration with only deterministic mock utility tools enabled; no repository command, network probe, commit, or release operation can run. The model request still uses the configured provider credentials.

The JSON report records task outcome, first-attempt outcome, correction burden, every tool call/result, tool errors, and the final answer. Correction burden is the number of standardized evaluator follow-up prompts (zero or one), not the model's confidence. Graders inspect tool evidence and task outcomes only. The unavailable-scanner case expects one explicit tool error; other unexpected tool errors remain visible in the report.

Fixture definitions and tool outputs are deterministic. Model-backed results can vary by provider/model version and sampling; retain the report with the model identifier when comparing runs. `pnpm test` does not discover or execute this separate evaluation suite.
