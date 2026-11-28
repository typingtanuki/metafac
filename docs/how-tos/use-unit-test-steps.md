---

id: "use-unit-test-steps"
title: "Run project unit, browser, and end-to-end tests"
revision: 2
trailingNewlines: 1
description: "How-to for Run project unit, browser, and end-to-end tests; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run project unit, browser, and end-to-end tests

Rust provides direct test execution through `metafac::unit_tests::run_unit_tests(&UnitTestOptions)`. The supported frameworks are Jest, Node, JUnit, Vitest, and Playwright. Choose `TestFramework` and `TestScope` explicitly when detection is ambiguous or browser/end-to-end execution is intended.

`UnitTestOptions` supplies the project path, optional framework and scope, selected project names, and optional timeout. Browser and end-to-end scopes require explicit compatible framework configuration; Vitest and Playwright are not auto-detected to avoid launching them implicitly. The scope is caller-declared and does not validate that test files match the label.

The result reports selected framework/scope, pass status, exit code, summary, and retained output reference. Missing tools and timeouts return errors. Running browser or end-to-end tests may launch browsers, contact configured applications, write results, and consume substantial resources; authorize these effects independently.

Rust provides no equivalent to the former TypeScript `runUnitTestsStep` workflow adapter. Call the direct operation from a caller-owned workflow if required. See [`metafac::unit_tests`](../../rust/src/unit_tests.rs).
