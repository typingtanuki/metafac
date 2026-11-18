# Prepare a dependency update for review

`planDependencyUpdate(options)` from `metafac/integrations/dependency-updates` accepts explicit manifest paths, lockfile paths with their pre-update SHA-256 baselines, and evidence for integrity, license, vulnerability, and test checks. It hashes the current repository-contained manifests and lockfiles and returns a pull-request title/body that binds the lockfile before/after digests and check evidence.

The plan is ready for review only when every selected lockfile changed, every required check passed, and every declared policy exception has a named approval. Failed checks and unapproved exceptions produce a `readyForReview: false` plan; do not create a PR from it. This operation never runs package managers, modifies dependencies, creates or merges a PR, or validates the truth of supplied checks and approvals. The caller owns update execution and PR publication; use a trusted host-owned PR operation after checking `readyForReview`.
