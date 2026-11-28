---

id: "use-java-artifacts"
title: "Verify JAR signatures and create native installers"
revision: 2
trailingNewlines: 1
description: "How-to for Verify JAR signatures and create native installers; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Verify JAR signatures and create native installers

The Rust crate exposes these operations through `metafac::java_artifacts`:

- `verify_jar_signature(&VerifyJarSignatureOptions, runner)` verifies a repository-contained JAR and records its SHA-256. Signature verification does not assess publisher identity or certificate trust.
- `create_jpackage_installer(&CreateJpackageInstallerOptions, runner)` packages an input directory and main JAR into a native installer and records its digest.

Select repository-relative input and output paths explicitly. Supported `JpackageFormat` values are `Exe`/`Msi` on Windows, `Dmg`/`Pkg` on macOS, and `Deb`/`Rpm` on Linux. Use a matching host OS and a JDK containing `jpackage`; installers are not cross-compiled. The destination parent must exist, the destination must not already exist or be inside the input directory, and partial output may remain when packaging fails.

The operations run locally with bounded timeouts. The Rust API does not provide the removed workflow-step adapters; call the module operation from caller-owned workflow code and evaluate its result there. Build operations that create the inputs are separate and must be selected explicitly. Review project-controlled inputs and authorize local execution/output creation before use.

See [Oracle jarsigner documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jarsigner.html) and [Oracle jpackage documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jpackage.html).
