import { availableWorkflows } from "../workflow/catalog.js";
import type { RegisteredWorkflow } from "../workflow/types.js";

const reusableModules = [
  ["Workflow types and graph contracts", "src/workflow/types.ts"],
  ["Workflow execution and graph validation", "src/workflow/runner.ts"],
  ["Workflow metadata keys", "src/workflow/metadata.ts"],
  ["Technology command steps and checks", "src/integrations/technology-commands.ts"],
  ["Project validation", "src/integrations/project-validation.ts"],
  ["Compiler, linter, and unit-test adapters", "src/integrations/compilers.ts, src/integrations/linters.ts, src/integrations/unit-tests.ts"],
  ["Security scanning and container checks", "src/integrations/security-scan.ts, src/integrations/container-check.ts"],
  ["Git, pull requests, and task trackers", "src/integrations/git-workflow.ts, src/integrations/pull-requests.ts, src/integrations/task-tracker.ts"],
  ["Network, SSH, diagnostics, and resources", "src/integrations/network-diagnostics.ts, src/integrations/ssh.ts, src/integrations/host-diagnostics.ts, src/integrations/system-resources.ts"],
] as const;

export function formatMetafacPrime(workflows: readonly RegisteredWorkflow[] = availableWorkflows): string {
  const workflowSections = workflows.map((workflow) => {
    const steps = workflow.steps.map(({ name, description }) => `- **${name}:** ${description}`).join("\n");
    return `### ${workflow.name}\n${workflow.description}\n\n${steps}`;
  }).join("\n\n");
  const moduleList = reusableModules.map(([purpose, path]) => `- ${purpose}: \`${path}\``).join("\n");

  return `# Metafac workflow authoring context

Metafac workflows are typed TypeScript directed graphs. Use existing exports instead of reimplementing checks, actions, integrations, or built-in behavior. The following catalog and step descriptions are read from this metafac installation.

## Composition patterns

- Import the graph types from \`src/workflow/types.ts\`; create a \`Workflow<Options>\` with a unique name, a \`startStep\`, and named steps.
- Give each step a single responsibility and explicit \`next\` edge. A string edge continues linearly; \`{ check, onPass, onFailure }\` routes conditionally.
- Checks are pure and return \`true\` or a failure explanation. Actions perform side effects and may update \`options.context.metadata\`.
- Combine optional option types for workflow inputs. Check/action options receive those values plus workflow context.
- Retry loops must be bounded with a gate or \`maxStepExecutions\`; all edge targets must name real steps.
- Run a graph with the runner from \`src/workflow/runner.ts\`. Test graph behavior with fake actions or temporary paths before integrating it.

## Registered workflow patterns and steps

${workflowSections || "No workflows are registered in this metafac installation."}

## Reusable module locations

These paths are relative to the metafac source checkout. Inspect the module's current exports and types before importing; do not guess export names.

${moduleList}

Built-in workflows are composed in \`src/workflow/technology-workflows.ts\` and \`src/workflow/review-workflow.ts\`, then registered in \`src/workflow/catalog.ts\`. Reuse their step declarations from \`src/workflow/steps/\` where they match the request. A workflow tailored to another repository should be kept in that repository and should not be added to the built-in catalog unless explicitly requested.
`;
}
