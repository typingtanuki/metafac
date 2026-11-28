---

id: "ecosystem-support"
title: "Ecosystem support scorecard"
revision: 2
trailingNewlines: 1
description: "Reference for Ecosystem support scorecard and its current contract, requirements, and limits."
quadrant: reference
---

# Ecosystem support scorecard

This scorecard describes the Rust crate's implemented operation areas, not exhaustive language/toolchain coverage. “Implemented” means the Rust module exports operations for that area; it does not claim every toolchain is installed in CI or every target is supported. A module's documented requirements and effects remain authoritative. TypeScript workflow adapters are not Rust crate APIs.

| Ecosystem | Build / validation | Analysis / test | Package / release | References |
| --- | --- | --- | --- | --- |
| Kotlin / Java | Gradle and Maven commands; KMP platform build/publication utilities | Kotlin analysis; Gradle and managed Android tests; Android instrumentation | JAR inspection, jpackage, KMP Apple and Maven operations | [`gradle_tests`](../../rust/src/gradle_tests.rs), [`maven_commands`](../../rust/src/maven_commands.rs), [`kotlin_analysis`](../../rust/src/kotlin_analysis.rs), [`java_artifacts`](../../rust/src/java_artifacts.rs), [`kmp_apple`](../../rust/src/kmp_apple.rs) |
| Rust | Cargo command and package verification operations; cargo-deny checks | Cargo validation and dependency policy | Generic digest-bound registry publication supports crates.io; no Cargo-specific release workflow | [`rust_commands`](../../rust/src/rust_commands.rs), [`rust_packages`](../../rust/src/rust_packages.rs), [`cargo_deny`](../../rust/src/cargo_deny.rs), [`registry_publishing`](../../rust/src/registry_publishing.rs) |
| Go | Go build and validation operations | Go module integrity/privacy inspection, race/coverage operations, govulncheck | No Go-specific publishing module | [`go_commands`](../../rust/src/go_commands.rs), [`go_modules`](../../rust/src/go_modules.rs), [`go_test_operations`](../../rust/src/go_test_operations.rs), [`go_vulncheck`](../../rust/src/go_vulncheck.rs) |
| TypeScript / JavaScript | Node package manager script execution; generic compiler/linter operations | Generic unit-test operations and npm registry signature/provenance checks | Generic digest-bound registry publication supports npm; no npm-specific release workflow | [`node_package_manager`](../../rust/src/node_package_manager.rs), [`compilers`](../../rust/src/compilers.rs), [`unit_tests`](../../rust/src/unit_tests.rs), [`npm_audit_signatures`](../../rust/src/npm_audit_signatures.rs), [`registry_publishing`](../../rust/src/registry_publishing.rs) |
| C# / .NET | .NET build/validation and NuGet restore/audit | Formatting and test operations | NuGet pack/local publish and separately authorized remote push operations | [`dotnet_commands`](../../rust/src/dotnet_commands.rs), [`nuget_restore`](../../rust/src/nuget_restore.rs), [`dotnet_artifacts`](../../rust/src/dotnet_artifacts.rs) |

Generic artifact signing, SBOM, provenance, dependency policy, and publication utilities may apply across ecosystems, but do not imply ecosystem-specific signing providers, registry workflows, or policy parity. See the [capability index](capabilities.md) for operation effects and host/tool requirements.

The npm API v2 remains a separate JavaScript plugin boundary hosted by the Rust CLI via Node.js. Its package contract is documented in the [plugin API reference](plugin-api.md); it is not the primary Rust library API. Workflow samples/adapters may be TypeScript-only and do not imply Rust equivalents. Tool versions, target matrices, credentials, and authorization remain caller-owned unless a specific module contract provides otherwise.
