# pnpm workflow

Uses the shared [feature workflow](feature-workflows.md), then runs the target's pnpm `build` and `test` scripts. Requires pnpm and both scripts in the project. The feature request, repository, and separate developer/reviewer models are interactive inputs. Either command failing prevents commit; no stack autodetection.
The optional Lighthouse step runs after validation when configured; it requires an already-running web application URL and locally installed Lighthouse CLI.