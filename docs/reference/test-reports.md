---

id: "test-reports"
title: "Test report handling"
revision: 2
trailingNewlines: 1
description: "Reference for Test report handling and its current contract, requirements, and limits."
quadrant: reference
---

# Test report handling

The Rust crate exposes [`parse_test_reports`](../../rust/src/test_reports.rs) through `metafac::test_reports`. It parses explicitly selected JUnit XML, TRX, and Go test JSON reports; returns aggregate counts, bounded failure details, SHA-256 digests, and caller-provided filters and scope. The old TypeScript package path is not part of the Rust crate.

`TestReportOptions` requires one to 128 unique report paths. Reports are canonicalized, limited to 256 MiB each, and must be valid UTF-8. XML parsing rejects DTDs and malformed structure; failure details and test-case counts are bounded. This API parses reports but does not execute tests or decide whether a pipeline should pass. Combine report evidence with command status and explicit test scope. See the [Rust library API](library-api.md) for current module boundaries.
