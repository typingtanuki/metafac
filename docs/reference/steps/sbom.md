# Artifact SBOM step

`createSbomStep(runtime?)` from `metafac/workflow/steps/code/sbom` generates an SPDX or CycloneDX JSON document for one explicit target. The direct API is `generateSbom(options, runtime?)` from `metafac/integrations/sbom`.

Targets and their scope are explicit:

- `source-directory`: repository-relative source directory; result scope is `source`.
- `package` or `binary`: repository-relative package archive or file; result scope is `deployed-artifact` and includes the input SHA-256.
- `image`: container image reference pinned to `@sha256:<64 hex digits>` and an explicit `registry`, `docker`, `podman`, or `containerd` source; result scope is `deployed-artifact` and records the immutable image digest.

Only `cyclonedx-json` and `spdx-json` are accepted. Syft's `version --output json` is run before scanning; a successful result records its exact version, target/scope, generator logs, component count, output path, size, and SHA-256. The standard document is structurally checked and limited to 64 MiB. Existing outputs are never overwritten; output parent directories must already exist inside the repository, and output files must be new repository-relative `.json` paths.

The action records results under `SBOM_RESULTS`, declares local execution/write and network-read effects, and fails unless Syft succeeds and emits a valid standards-based document. Timeouts apply independently to the version and scan commands and default to five minutes each.

Syft's package catalogers provide an inventory, not proof of completeness, authenticity, vulnerability status, or build provenance. Local targets and output paths must be inside the repository; source-directory scans set Syft `--base-path` to the selected directory to prevent path traversal above it. Output should be Git-ignored so it does not change the source fingerprint. Registry scans can read images over the network using ambient Syft/container-runtime configuration and credentials. The workflow step does not authorize registry access or container-daemon access; hosts must gate those effects independently.

See the [usage guide](../../how-to-guides/use-sbom.md) and [Syft scan target reference](https://oss.anchore.com/docs/guides/sbom/scan-targets/).
