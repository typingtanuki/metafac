# Run a configured metafac workflow

**Use this guide when:** the current Git repository has already been initialized with `metafac init`.

From the repository root or any subdirectory, run:

```sh
metafac run
```

Metafac locates the Git root, reads `.metafac.json`, resolves its registered workflow, and runs it with that repository path. A feature workflow still prompts for the feature request and model selections; it does not ask you to choose a workflow or target repository again. Other workflow-specific prompts remain available.

If configuration is missing, malformed, uses an unsupported version, or names a workflow unavailable in this installed metafac version, the command stops with an actionable error. Run `metafac init` to create or replace the configuration. The configuration format is documented in the [reference](../reference/metafac-config.md).

Run history remains available through `metafac history`, `metafac show <run-id>`, and `metafac metrics [limit | run-id]` from any directory.
