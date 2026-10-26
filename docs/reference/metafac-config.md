# Repository configuration reference

`metafac init` creates `.metafac.json` in the root of the current Git repository. The current configuration version is `1`.

```json
{
  "version": 1,
  "workflow": "pnpm workflow"
}
```

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `version` | integer | yes | Configuration schema version. Currently must be `1`. |
| `workflow` | string | yes | Exact registered workflow name, such as `pnpm workflow`. |

Only registered workflows from the installed metafac version are accepted. Unknown workflow names, unsupported versions, malformed JSON, and additional fields are rejected rather than ignored. `metafac init` asks before replacing an existing file. Configuration contains no credentials; workflow-specific interactive prompts may still collect inputs when `metafac run` executes.
