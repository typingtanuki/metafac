# Repository configuration reference

Legacy `metafac run` reads `.metafac.json` from the current Git repository root. The current configuration version is `1`. `metafac init` no longer creates or edits this file; it installs agent skills and repository guidance instead.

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

Only registered workflows from the installed metafac version are accepted. Unknown workflow names, unsupported versions, malformed JSON, and additional fields are rejected rather than ignored. Existing version-1 files continue to work with `metafac run`; configuration contains no credentials, and workflow-specific prompts may collect inputs when that command executes.
