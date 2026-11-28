---

id: "run-gradle-tests"
title: "Gradle test operation"
revision: 1
trailingNewlines: 1
---

# Gradle test operation

The former TypeScript workflow Action/step adapters are not part of the Rust crate; there is no packaged workflow-step catalog. Rust provides the direct `run_gradle_tests` operation in [`gradle_tests`](../../../rust/src/gradle_tests.rs). It runs Gradle tests and returns a structured result; it does not append workflow metadata or provide the former step composition.

The caller selects the project and authorizes local execution. Gradle configuration and plugins may run project-controlled code and write caches. See the Rust module for current inputs and result fields.
