---

id: "read-ci-status"
title: "Read commit-bound CI status"
revision: 2
trailingNewlines: 1
description: "How-to for Read commit-bound CI status; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Read commit-bound CI status

The Rust API is `metafac::ci_status::CiStatusClient::read`, configured with a `CiStatusOptions` value. It reports GitHub Actions or GitLab pipeline status for one explicit full commit SHA, with provider, commit SHA, normalized checks, state (`Success`, `Failure`, or `Pending`), and completeness. Missing or incomplete results remain pending; no checks never pass. GitLab pipelines are filtered to the requested SHA.

This API reads existing CI state only; it does not dispatch workflows, cancel runs, merge, or publish. GitHub requires authenticated `gh`; GitLab requires authenticated `glab` and a project path or numeric ID. Provider-specific check and pipeline names are retained. Interpret completeness together with state: pending can mean running, no checks, or incomplete provider data.
