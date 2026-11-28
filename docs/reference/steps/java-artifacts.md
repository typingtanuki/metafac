---

id: "java-artifacts"
title: "JVM artifact operations"
revision: 2
trailingNewlines: 0
---

# JVM artifact operations

The former TypeScript workflow-step adapters are not part of the Rust crate; there is no packaged workflow-step catalog. Rust provides direct JAR signature verification and `jpackage` installer operations in [`java_artifacts`](../../../rust/src/java_artifacts.rs). The caller selects and invokes these operations; the package does not compose a workflow or build the input artifact.

Verification establishes signature validity, not trusted publisher identity. Packaging creates a local installer and does not sign or publish it. See the [usage guide](../../how-tos/use-java-artifacts.md), [Oracle jarsigner documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jarsigner.html), and [Oracle jpackage documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jpackage.html).
