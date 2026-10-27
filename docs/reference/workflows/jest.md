# Jest workflow

Uses the shared [feature workflow](feature-workflows.md), then runs `npm exec --offline -- jest --runInBand`. Requires npm and Jest already installed in the target; it deliberately runs the selected suite rather than autodetecting test tools. Inputs are the interactive feature request, repository, and separate developer/reviewer models. Nonzero result blocks commit.
The optional Lighthouse step runs after validation when configured; it requires an already-running web application URL and locally installed Lighthouse CLI.