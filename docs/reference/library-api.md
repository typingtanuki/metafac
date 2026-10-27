# Library API

Metafac is consumed as a TypeScript library. Its package export map exposes subpaths under `metafac/integrations/*` and `metafac/workflow/*`; there is no root CLI entrypoint, default workflow, or registered workflow catalog.

See the [agent capability index](capabilities.md) for task-oriented entry points, input/result summaries, side effects, and credential requirements.
`agentToolContracts` is a selected set of tool-boundary schemas, not a complete registry or dispatcher for every integration. Hosts must wire operations, enforce authorization, and validate results; its effect and credential metadata are hints, not grants.


## Use a focused integration

Import only the operation needed by the agent task:

```ts
import { getDiskUsage } from "metafac/integrations/system-resources";

const usage = await getDiskUsage(process.cwd());
```

Integrations return typed data and own process/API details. Review each module's options and error behavior before invoking effects. Credential-bearing integrations use operator-controlled environment variables and documented trust boundaries.

Workflow types, steps, actions, checks, and `runWorkflow` support caller-owned graphs when operations require explicit ordering, state, or conditional transitions. See [Compose workflows from utilities](../how-to-guides/compose-workflows.md) for a runnable graph sample and the [feature](workflows/feature-workflows.md) and [closed-bead review](workflows/review-closed-bead.md) composition samples.

A direct integration call is preferable when sequencing adds no useful behavior. Graphs are never selected or executed automatically.


## Testing integrations

External operations accept runtime adapters where appropriate. Use injected command/request functions and temporary repositories to test behavior without live credentials or remote services. Run the consumer project's typecheck and tests after composing a workflow.
