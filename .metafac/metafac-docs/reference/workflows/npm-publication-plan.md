---

id: "npm-publication-plan"
title: "npm publication plan — not enabled"
revision: 1
trailingNewlines: 1
---

# npm publication plan — not enabled

This decision plan applies only to a future standalone npm plugin package, not the Metafac repository's root release. The primary product is now a Rust crate/CLI; the root `package.json` and TypeScript library were removed. npm API v2 is a separate plugin boundary; no npm plugin publishing workflow is enabled or authorized by this plan. CI tests the Rust host and plugin bridge but does not publish npm packages.

## Recommendation after a public-release decision

Use a human-reviewed version PR, then npm staged publishing with an OIDC trusted publisher configured for **stage-only** access:

1. Adopt `release-please` for release PRs. It follows Conventional Commits, maintains version/changelog updates, and creates a tag/GitHub Release after a maintainer merges the PR; it does not publish package-manager artifacts. Decide whether `CHANGELOG.md` or `docs/RELEASE_NOTES.md` is the canonical release history before configuring it. Keep release PR checks and review required.
2. After the tagged commit is reviewed, an authorized maintainer manually dispatches a package-staging workflow against that exact `vMAJOR.MINOR.PATCH` tag. This explicit dispatch avoids relying on a tag event created by `GITHUB_TOKEN`: GitHub does not start a new workflow for most events caused by that token. Use a narrowly scoped GitHub App only if automatic tag-to-workflow handoff later becomes worth its extra credential and permission surface.
3. In an unprivileged job, check out the exact plugin tag, install that package's pinned Node/package-manager versions according to its lockfile, and run its own declared validation gates. Inspect the package contents and create one tarball. Retain its SHA-256 with the run evidence.
4. A separate minimal job downloads and verifies that tarball, then runs `npm stage publish <tarball>` using a GitHub-hosted runner and npm CLI 11.15.0 or newer. Grant `id-token: write` only to this job and configure the npm trusted publisher for the exact repository, workflow filename, and staging environment. Grant it **stage-publish only**, never direct `npm publish` or dist-tag permission. Do not expose a long-lived npm write token or run project build scripts in the OIDC-enabled job.
5. A maintainer reviews the staged name, version, downloaded tarball, checksums, source tag, CI result, and provenance before approving the stage in npm with 2FA. Reject unexpected stages. Verify the registry version and provenance after approval; a failed client response is not proof that staging or approval had no remote effect, so inspect npm's current staged/published state before retrying.

`npm stage publish` leaves the contents unavailable until a maintainer approves with 2FA. For a package that does not yet exist, npm creates a publicly visible `0.0.0-stage` placeholder when the first version is staged; the staged version's contents remain unavailable until approval. Treat that placeholder as a public product decision, not a harmless dry run. Staged publishing requires publish access, 2FA on the approving account, Node 22.14.0 or newer, and npm CLI 11.15.0 or newer. The repository CI already uses Node 22.19.0, but the release workflow must explicitly pin a compatible npm CLI version.

## Preconditions before enabling anything

- Maintainers explicitly decide the standalone plugin package is public, confirm its intended npm package name is available and controlled by the right account/organization, and approve the public placeholder behavior on first staging.
- Change the plugin package's `private: true` only as part of that approved release work. Add the exact public GitHub `repository.url` to its metadata; npm requires it to match the publishing source for trusted publishing and provenance.
- Confirm repository visibility. npm provenance from GitHub Actions is generated only for a public repository and public package. Trusted publishing itself can authenticate a workflow without a long-lived token, but it does not make a private source repository eligible for public provenance.
- Review plugin package contents, license, README, exported declarations, lockfile, and dependencies with that package's own quality gates and `npm pack --dry-run`. The Rust repository's gates do not validate an external plugin package artifact; neither check is approval to publish.
- Protect `v*` tag creation and use only reviewed tags. Pin third-party GitHub Actions to full commit SHAs, disable package-manager caches in the release build, use finite job timeouts, and set least-privilege permissions. Keep OIDC unavailable to PR/test jobs.
- Configure the npm trusted publisher only when ready to complete the first successful publish: npm says a new trusted-publisher setup must be validated by a successful publish within two days, and its workflow identity fields cannot be edited after creation. Verify the exact repository, workflow filename, and environment before creating it.

## Why staged OIDC instead of direct token publishing

npm recommends trusted publishing over long-lived tokens. Its GitHub Actions OIDC flow automatically creates provenance for a public package published from a public repository. The trusted publisher can be restricted to `npm stage publish`; an authorized maintainer's later 2FA approval is the human publication decision. This provides a final content-review gate after CI without granting the automation permission to make the version live.

Do not add `npm publish` to CI, store a bypass token, automatically approve stages, or treat provenance as proof the code is safe. Provenance links package content to a source and build workflow; it does not establish code quality or replace review.

## Alternatives and tradeoffs

- **Direct OIDC `npm publish` behind a protected GitHub environment:** fewer stages and a clear environment reviewer gate, but approval happens before publication rather than after a human can inspect npm's staged package. Keep this as an explicit alternative only if npm staged review is unacceptable.
- **Changesets:** appropriate if release notes and version intent should be declared in per-change files, especially if this becomes a multi-package workspace. It adds contributor workflow and files for this currently single-package repository. Prefer it only if maintainers want that explicit changeset discipline over Conventional Commit-derived release PRs.
- **Manual version/tag and publish:** lowest automation, but offers no release PR or repeatable validation. The existing source-release sample is not an npm publishing solution.

No workflow, npm configuration, package visibility, token, trusted publisher, or release PR bot is configured by this plan. Enabling publication remains a separate, explicit maintainer decision.

## Primary references

- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers)
- [npm staged publishing](https://docs.npmjs.com/staged-publishing)
- [npm `stage` command](https://docs.npmjs.com/cli/v11/commands/npm-stage)
- [npm provenance](https://docs.npmjs.com/generating-provenance-statements)
- [Google release-please](https://github.com/googleapis/release-please)
- [GitHub Actions workflow triggers and `GITHUB_TOKEN`](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
- [Existing protected source-release sample](release-approval.md)
