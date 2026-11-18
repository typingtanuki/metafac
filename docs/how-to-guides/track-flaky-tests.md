# Preserve flaky-test evidence

`summarizeTestHistory` keeps ordered per-test attempts tied to an explicit environment ID. A failure followed by a pass is `flaky`, not `passed`; all failures remain `failed`, and no attempts is `unknown`. Failed attempts require retained failure details. The API summarizes caller-collected test output and does not retry tests or infer environment equivalence.

Record the complete result with CI evidence and keep flaky tests visible as a distinct status. A successful retry must not erase the original failed attempt or silently satisfy a release gate; caller policy decides whether a flaky result blocks release.
