# Generate artifact-specific SBOMs

Use the direct `generateSbom()` integration or compose `createSbomStep()` into a caller-owned workflow. Syft must be installed on the host. Each operation selects one target and writes one new standards-based JSON document.

```ts
import { generateSbom } from "metafac/integrations/sbom";

const result = await generateSbom({
  repositoryPath: process.cwd(),
  target: { kind: "package", path: "dist/app.jar" },
  format: "cyclonedx-json",
  outputPath: "artifacts/sbom/app.cdx.json",
});
if (!result.passed) throw new Error(result.summary);
console.log(result.sbomPath, result.sbomSha256, result.generator?.version, result.scope);
```

Choose `format: "cyclonedx-json"` or `"spdx-json"`. Targets:

```ts
{ kind: "source-directory", path: "src" } // scope: source
{ kind: "package", path: "dist/library.nupkg" } // scope: deployed-artifact
{ kind: "binary", path: "dist/server" } // scope: deployed-artifact
{
  kind: "image",
  reference: "registry.example/app@sha256:<64-hex-digest>",
  source: "registry", // registry, docker, podman, or containerd
} // scope: deployed-artifact
```

Image references must be pinned to a SHA-256 digest. The source is explicit to prevent Syft from silently switching between local daemons and registry resolution. Registry scans can access the network and may use ambient container-runtime/Syft credentials; do not place credentials in image references. Workflow hosts must independently authorize network and daemon access.

The result preserves the Syft generator version, inventory scope, input digest for package/binary files or immutable image digest, repository source fingerprint, SBOM path/size/digest, component count, and command log references. It does not establish catalog completeness, source-to-binary correspondence, signature trust, vulnerability status, or provenance. A source-directory scan uses Syft `--base-path` to keep symlink traversal within the selected directory; it is a catalog of that directory, not a resolved build graph.

Output paths must be new repository-relative `.json` files inside an existing repository-contained directory. Parent directories are not created, and existing files are never overwritten. Put outputs in a Git-ignored directory: otherwise the generated document changes the Git-addable source fingerprint and the operation fails as `source-changed`. Syft errors and malformed/wrong-format output fail closed; partial outputs remain on disk for diagnosis. Each command has a bounded timeout (default five minutes). Syft's output is limited to 64 MiB and malformed or oversized documents fail.

```ts
import { createSbomStep } from "metafac/workflow/steps/code/sbom";

const sbomStep = createSbomStep();
// Add sbomStep to a caller-owned Workflow and supply the same target/format/outputPath input.
```

The workflow adapter stores results under `SBOM_RESULTS`, then fails the step unless a valid document was written. It does not publish the SBOM or authorize its use as a release gate.

References: [Syft scan targets](https://oss.anchore.com/docs/guides/sbom/scan-targets/), [Syft output formats](https://oss.anchore.com/docs/guides/sbom/formats/), [Syft CLI](https://oss.anchore.com/docs/reference/syft/cli/).
