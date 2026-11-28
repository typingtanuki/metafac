---

id: "track-flaky-tests"
title: "Preserve flaky-test history"
revision: 2
trailingNewlines: 1
description: "How-to for Preserve flaky-test history; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Preserve flaky-test history

`metafac::workflow_flaky_tests::summarize_flaky_test_history` validates caller-collected attempts for one test and explicit environment ID, retains every attempt, and classifies the combined outcomes. Any mixture of passes and failures is `Flaky`; all-pass is `Passed`, all-fail is `Failed`, and an empty history is `Unknown`. A failure requires nonempty failure evidence. Attempts must be numbered consecutively from 1, have RFC 3339 start times and finite nonnegative durations, and the history is limited to 100 attempts.

Keep original failure evidence and subsequent passes in the history; a successful retry is not a clean pass and is not automatically acceptable for a release gate. The module neither runs nor retries tests, nor does it establish that environment IDs represent equivalent conditions. The caller defines policy for interpreting each classification.

For workflow composition, call the summarizer from a caller-owned `WorkflowAction`, or evaluate its result in a caller-owned `WorkflowCheck`; the Rust crate provides no step adapter.
