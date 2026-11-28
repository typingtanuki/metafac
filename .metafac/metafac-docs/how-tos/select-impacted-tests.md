---

id: "select-impacted-tests"
title: "Select tests by changed-file impact"
revision: 2
trailingNewlines: 1
description: "How-to for Select tests by changed-file impact; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Select tests by changed-file impact

`selectImpactedTests` maps explicit repository-relative source prefixes to test paths. The result includes sorted test paths and per-file rationale for inspection. An unmapped file, an empty change list, or a mapping without tests selects the configured fallback suite; an empty fallback is rejected. The result always marks `fullSuiteRequired: true`.

This is an opt-in feedback optimization, not a release gate or proof that selected tests cover all behavior. Run the full required test suite before merge/release even when a local iteration used an impact-selected subset. Keep rules reviewed and conservative; unknown files must broaden coverage, never produce zero tests.
