import { availableWorkflows } from "../workflow/catalog.js";
import type { RegisteredWorkflow } from "../workflow/types.js";

const reusableModules = [
  ["Workflow types and graph contracts", "metafac/workflow/types"],
  ["Workflow execution and graph validation", "metafac/workflow/runner"],
  ["Workflow metadata keys", "metafac/workflow/metadata"],
  ["Technology command steps and checks", "metafac/integrations/technology-commands"],
  ["Project validation", "metafac/integrations/project-validation"],
  ["Compiler, linter, and unit-test adapters", "metafac/integrations/compilers, metafac/integrations/linters, metafac/integrations/unit-tests"],
  ["Security scanning and container checks", "metafac/integrations/security-scan, metafac/integrations/container-check"],
  ["Git, pull requests, and task trackers", "metafac/integrations/git-workflow, metafac/integrations/pull-requests, metafac/integrations/task-tracker"],
  ["Network, SSH, diagnostics, and resources", "metafac/integrations/network-diagnostics, metafac/integrations/ssh, metafac/integrations/host-diagnostics, metafac/integrations/system-resources"],
] as const;

export function formatMetafacPrime(workflows: readonly RegisteredWorkflow[] = availableWorkflows): string {
  const workflowSections = workflows.map((workflow) => {
    const steps = workflow.steps.map(({ name, description }) => `- **${name}:** ${description}`).join("\n");
    return `### ${workflow.name}\n${workflow.description}\n\n${steps}`;
  }).join("\n\n");
  const moduleList = reusableModules.map(([purpose, path]) => `- ${purpose}: \`${path}\``).join("\n");

  return `# Metafac workflow authoring context

Metafac workflows are typed TypeScript directed graphs. Run \`metafac init\` in the target repository first; it installs the local dev dependency that makes the package imports below available. Use existing exports instead of reimplementing checks, actions, integrations, or built-in behavior. The following catalog and step descriptions are read from this metafac installation.

## Composition patterns

- Import graph types and the runner from \`metafac/workflow/types\` and \`metafac/workflow/runner\`; create a \`Workflow<Options>\` with a unique name, a \`startStep\`, and named steps.
- Give each step a single responsibility and explicit \`next\` edge. A string edge continues linearly; \`{ check, onPass, onFailure }\` routes conditionally.
- Checks are pure and return \`true\` or a failure explanation. Actions perform side effects and may update \`options.context.metadata\`.
- Any action that calls a model must be preceded on every reachable path by the selector for the role it reads (for example, select the \`reviewer\` model before documentation updates, reviews, or other reviewer work). Selecting one role does not select another; keep model selection after required repository gates and before the first consumer.
- Combine optional option types for workflow inputs. Check/action options receive those values plus workflow context.
- Retry loops must be bounded with a gate or \`maxStepExecutions\`; all edge targets must name real steps.
- Import reusable steps from \`metafac/workflow/steps/<category>/<module>\` and utilities from \`metafac/integrations/<module>\`; inspect exports and types before use.
- Export each workflow as a named \`workflow\` object and make the TypeScript file directly executable: when it is the entry-point module, call \`runWorkflow(workflow, { repositoryPath: process.cwd() })\` from \`metafac/workflow/runner\`. Guard this with an \`import.meta.url\` versus \`process.argv[1]\` entry-point check so importing the file for validation does not run it. This lets users invoke the file with \`pnpm exec tsx <workflow.ts>\` without a separate launcher; no package script or wrapper is needed unless specifically requested.
- Validate with \`metafac check <workflow.ts>\`; this imports the file and checks the graph without executing workflow steps. Direct execution can also use \`metafac run <workflow.ts>\`.

## Registered workflow patterns and steps

${workflowSections || "No workflows are registered in this metafac installation."}

## Reusable module locations

These package subpaths are installed into the target repository by \`metafac init\`. Inspect a module's current exports and types before importing; do not guess export names.

${moduleList}

Reusable step modules are exposed under \`metafac/workflow/steps/\`; integrations are exposed under \`metafac/integrations/\`. A workflow tailored to another repository should be kept in that repository and should not be added to the built-in catalog unless explicitly requested.
`;
}
