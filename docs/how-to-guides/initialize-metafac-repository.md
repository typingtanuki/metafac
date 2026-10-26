# Initialize a repository with metafac

**Use this guide when:** preparing a Git repository to run a saved Software Factory workflow.

From the target repository (or one of its subdirectories), run:

```sh
metafac init
```

Choose one of the registered workflows. The CLI writes `.metafac.json` at the Git repository root, even when invoked below the root. If a configuration file already exists, `metafac init` asks before replacing it; declining leaves it unchanged. The selected workflow is saved by its registered name and can be inspected in the [configuration reference](../reference/metafac-config.md).

The file contains workflow selection only, not credentials. Keep provider/model credentials in their existing environment or pi configuration. It is an ordinary repository file; commit it if other contributors should use the same default workflow. Run `metafac run` after initialization to execute it.
