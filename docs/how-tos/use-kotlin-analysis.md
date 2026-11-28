---

id: "use-kotlin-analysis"
title: "Run Kotlin static analysis with structured findings"
revision: 2
trailingNewlines: 1
description: "How-to for Run Kotlin static analysis with structured findings; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run Kotlin static analysis with structured findings

Use `metafac::kotlin_analysis::run_kotlin_analysis` with explicit `KotlinAnalysisOptions` when a project has a configured Detekt, ktlint, or other Gradle analysis task. Select `KotlinAnalysisTool::Detekt`, `Ktlint`, or `GradleTask`; provide the task when needed, and for `GradleTask` provide its `Style` or `Analysis` category.

Every invocation requires an explicit repository/project report path and `KotlinAnalysisReportFormat` (`Sarif` or `CheckstyleXml`). Configure the analysis plugin to emit that report; the operation does not guess plugin-specific report locations. Detekt Gradle reports commonly use `build/reports/detekt/detekt.sarif` or `.xml`; configure a ktlint reporter and select its generated report.

The result distinguishes style, analysis, and execution failures and includes parsed finding details (up to 1,000), counts, report path, and process-output reference. Reports are limited to 32 MiB; XML rejects DTDs and excessive nesting. The task uses the Gradle Wrapper when present, otherwise system Gradle. Gradle evaluates project-controlled build logic, plugins, and task code. The Rust crate does not provide the removed workflow adapter; compose the operation in caller-owned workflow code.

See [Detekt Gradle tasks and reports](https://detekt.dev/docs/1.23.8/gettingstarted/gradle), [Detekt report formats](https://detekt.dev/docs/1.23.8/introduction/reporting), and [ktlint Gradle tasks and reporters](https://github.com/JLLeitschuh/ktlint-gradle#tasks-added).
