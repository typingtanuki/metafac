# pnpm workflow

Uses the shared [feature workflow](feature-workflows.md), then runs the target's pnpm `build` and `test` scripts. Requires pnpm and both scripts in the project. The feature request, repository, and separate developer/reviewer models are interactive inputs. Either command failing prevents commit; no stack autodetection.