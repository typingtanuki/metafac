# npm workflow

Uses the shared [feature workflow](feature-workflows.md), then runs `npm run build` and `npm test` in the target. Requires npm and those project scripts. The feature request, repository, and separate developer/reviewer models are interactive inputs. Either command failing prevents commit; no stack autodetection.