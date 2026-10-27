# KMP Gradle workflow

Uses the shared [feature workflow](feature-workflows.md), then runs Gradle `build` and `allTests` through the wrapper. Requires a Kotlin Multiplatform Gradle project with the corresponding tasks. Inputs are feature request, repository, and independent developer/reviewer model selections. Either task failing blocks commit.
The optional Lighthouse step runs after validation when configured; it requires an already-running web application URL and locally installed Lighthouse CLI.