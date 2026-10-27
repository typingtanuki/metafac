# Java Gradle workflow

Uses the shared [feature workflow](feature-workflows.md) lifecycle, then runs Gradle `build` and `test` via the repository wrapper. Requires a Java Gradle target with wrapper and its configured JUnit tests. Inputs are collected interactively: feature request, repository, and independent developer/reviewer model selections. Build or test failure prevents commit.
The optional Lighthouse step runs after validation when configured; it requires an already-running web application URL and locally installed Lighthouse CLI.