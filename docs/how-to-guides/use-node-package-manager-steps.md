# Run Node package scripts with bounded output

Use `createNodePackageManagerSteps(packageManager, runtime?)` to add caller-owned workflow steps for the selected package manager's `test`, `build`, and `lint` scripts:

```ts
import { createNodePackageManagerSteps } from "metafac/workflow/steps/code/node-package-manager";
import type { Workflow, Step } from "metafac/workflow/types";
import type { NodePackageManagerOptions } from "metafac/integrations/node-package-manager";

const validationSteps = createNodePackageManagerSteps("pnpm");
const steps: Step<NodePackageManagerOptions>[] = [...validationSteps];
const workflow: Workflow<NodePackageManagerOptions> = {
  name: "Validate Node project",
  description: "Run project scripts",
  initialStep: steps[0]!.name,
  steps,
};
```

Supported managers: `npm`, `pnpm`, `yarn`, and `bun`. Each step runs `run <script>` in the supplied `projectPath`, shows the final 30 combined stdout/stderr lines by default, and reports the retained full-log path and exit code. Set `tailLines` in the step input to change the displayed tail. Any nonzero exit fails the workflow action. The runner does not install dependencies or select package scripts; required tools and scripts must already exist. Project scripts are executable code and may have side effects.
Workflow actions require a Git repository with a HEAD commit and reject a result if Git-addable source changes while the script runs. The direct integration does not impose this source-stability check.

The direct `runNodePackageScript(manager, script, options, runtime?)` integration returns `CommandOutput` for CLI callers that do not use workflow Steps. See [the command logging guide](run-logged-command.md) for output-file behavior.
