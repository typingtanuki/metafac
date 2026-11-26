# Prepare a dependency update for review

The Rust `metafac::dependency_updates` module provides dependency-update planning; use its exported Rust types and `plan_dependency_update` signature rather than the removed TypeScript `planDependencyUpdate` API. Caller-supplied check evidence and lockfile baselines are not independently authenticated.

The plan is ready for review only when the required evidence and policy conditions are satisfied. Planning does not run package managers, modify dependencies, create or merge a PR, or validate supplied evidence. The caller owns update execution and PR publication; authorize any PR operation separately.
