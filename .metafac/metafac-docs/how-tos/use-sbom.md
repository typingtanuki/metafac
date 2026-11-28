---

id: "use-sbom"
title: "Generate artifact-specific SBOMs"
revision: 2
trailingNewlines: 1
description: "How-to for Generate artifact-specific SBOMs; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Generate artifact-specific SBOMs

The Rust API is `metafac::sbom::generate_sbom(&GenerateSbomOptions, &dyn CommandRunner)`. It invokes host-installed Syft for one selected target and writes one new JSON document.

```rust
use metafac::sbom::{generate_sbom, GenerateSbomOptions, SbomFormat, SbomTarget};
use metafac::command_output::SystemCommandRunner;

let result = generate_sbom(&GenerateSbomOptions {
    repository_path: "/work/project".into(),
    target: SbomTarget::Package { path: "dist/app.jar".into() },
    format: SbomFormat::CycloneDxJson,
    output_path: "artifacts/sbom/app.cdx.json".into(),
    timeout_ms: None,
}, &SystemCommandRunner)?;
if !result.passed {
    return Err(result.summary.into());
}
```

`SbomFormat` supports CycloneDX JSON and SPDX JSON. `SbomTarget` supports a source directory, package, binary, or image; image references must be pinned to a SHA-256 digest and explicitly select the source (registry, Docker, Podman, or containerd). Registry scans can access the network and ambient container/Syft credentials, so authorize those effects independently.

The result includes generator version, scope, input or image digest, source fingerprint, SBOM path/size/digest, component count, and command records. It does not establish inventory completeness, source-to-binary correspondence, signature trust, vulnerability status, or provenance. Output must be a new repository-relative `.json` path in an existing repository-contained directory; generated output changes the source fingerprint, so use an ignored output directory.

There is no Rust workflow-step adapter corresponding to the former TypeScript `createSbomStep`. Compose this operation into a caller-owned workflow. See [Syft scan targets](https://oss.anchore.com/docs/guides/sbom/scan-targets/), [output formats](https://oss.anchore.com/docs/guides/sbom/formats/), and [CLI reference](https://oss.anchore.com/docs/reference/syft/cli/).
