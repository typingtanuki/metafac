---

id: "release-approval"
title: "Protected GitHub release workflow sample"
revision: 1
trailingNewlines: 1
---

# Protected GitHub release workflow sample

This is a caller-owned GitHub Actions template, not a workflow installed or executed by Metafac. It creates a source archive from one existing `vMAJOR.MINOR.PATCH` tag. Promotion to a GitHub Release requires both a manual `promote: true` input and approval from the separately configured `production` environment.

```yaml
name: Protected source release

on:
  workflow_dispatch:
    inputs:
      promote:
        description: Publish this tagged source archive as a GitHub Release
        type: boolean
        required: true
        default: false

permissions:
  contents: read

concurrency:
  group: source-release-${{ github.ref }}
  cancel-in-progress: false

jobs:
  validate:
    runs-on: ubuntu-24.04
    timeout-minutes: 2
    permissions: {}
    steps:
      - name: Require a stable version tag
        env:
          RELEASE_REF: ${{ github.ref }}
        run: |
          if [[ ! "$RELEASE_REF" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
            echo "Dispatch this workflow from a vMAJOR.MINOR.PATCH tag." >&2
            exit 1
          fi

  package:
    needs: validate
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Check out the selected tag
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # actions/checkout v7.0.1
        with:
          persist-credentials: false

      - name: Archive the exact tagged tree
        env:
          SOURCE_COMMIT: ${{ github.sha }}
        run: |
          mkdir -p "$RUNNER_TEMP/release"
          git archive --format=tar.gz --prefix=source/ \
            --output="$RUNNER_TEMP/release/source.tar.gz" "$SOURCE_COMMIT"
          (
            cd "$RUNNER_TEMP/release"
            sha256sum source.tar.gz > source.tar.gz.sha256
          )

      - name: Retain source archive for this workflow run
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # actions/upload-artifact v7.0.2
        with:
          name: tagged-source
          path: ${{ runner.temp }}/release/
          if-no-files-found: error
          retention-days: 7

  publish:
    needs: package
    if: ${{ inputs.promote }}
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    environment:
      name: production
    permissions:
      contents: write
    steps:
      - name: Download archive from this workflow run
        uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # actions/download-artifact v8.0.2
        with:
          name: tagged-source
          path: release

      - name: Verify archive transfer
        run: cd release && sha256sum --check source.tar.gz.sha256

      - name: Create the GitHub Release
        env:
          GH_TOKEN: ${{ github.token }}
          RELEASE_TAG: ${{ github.ref_name }}
        run: gh release create "$RELEASE_TAG" release/source.tar.gz release/source.tar.gz.sha256 --verify-tag --generate-notes
```

## Configure the protection outside YAML

Before enabling this template, repository administrators must create the `production` environment in **Settings → Environments** and configure all of these rules:

1. Add trusted required reviewers; enable **Prevent self-review**.
2. Disable administrator bypass of protection rules.
3. Restrict deployment refs to the approved `v*` tag pattern. Protect tag creation/update separately so an approved tag cannot be moved after review.
4. Keep production secrets out of repository-wide secrets; this sample needs only the job-scoped `GITHUB_TOKEN`.

A job referencing an environment that does not exist can create an unprotected environment. The YAML name alone is not an approval gate. Verify environment settings and tag rules before treating a run as production-protected. The explicit `promote` input prevents accidental release runs; environment reviewers provide the independent human approval. Dispatch from a version tag, inspect the proposed ref, and approve only the intended deployment.

## Security boundaries

- The only trigger is manual dispatch; there is no pull-request or `workflow_run` path. The validation job uses no token permissions. The packaging job has read-only contents access and runs only `git archive`, not repository build scripts.
- Third-party actions are pinned to full commit SHAs. The pinned commits correspond to the named upstream releases: [checkout v7.0.1](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1), [upload-artifact v7.0.2](https://github.com/actions/upload-artifact/commit/cf430e030ddbb5b0abf93d22962f4752f3646cd9), and [download-artifact v8.0.2](https://github.com/actions/download-artifact/commit/9000827ccba6bdab643e8b6fd33ac0654aef8333). Review action source and update pins deliberately; use Dependabot or a reviewed update process to track releases.
- Only the protected publish job receives `contents: write`; it downloads the same-run artifact, checks its SHA-256, and uses the `GITHUB_TOKEN` from an environment variable rather than a command argument. It does not check out or execute the tagged source in the privileged job.
- The SHA-256 sidecar detects archive corruption or transfer errors; it does not authenticate the build or prove provenance. This template publishes source, not compiled binaries. A release failure may occur after GitHub created the release; inspect the tag's release and assets before retrying. Do not assume a failed client response means no remote change.

GitHub references: [secure use](https://docs.github.com/en/actions/reference/security/secure-use), [environment protections](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments), and [workflow token permissions](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token#modifying-the-permissions-for-the-github_token).
