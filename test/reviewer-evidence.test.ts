import assert from "node:assert/strict";
import { test } from "node:test";
import { createReviewerEvidenceBundle } from "../src/workflow/reviewer-evidence.js";

const fingerprint = "source-fingerprint-1";
const validInput = {
  pullRequestUrl: "https://github.com/acme/app/pull/42",
  sourceRevision: "a".repeat(40),
  sourceFingerprint: fingerprint,
  expectedChecks: ["test", "lint"],
  checks: [{ name: "test", status: "passed" as const, sourceFingerprint: fingerprint }],
  expectedArtifacts: ["app.apk"],
  artifacts: [{ name: "app.apk", digest: "b".repeat(64), sourceFingerprint: "old-source" }],
  failures: ["lint failed"],
  unresolvedRisks: ["Signer identity not independently verified"],
};

test("review bundle binds evidence to a PR revision and labels missing or stale results", () => {
  const bundle = createReviewerEvidenceBundle(validInput);
  assert.deepEqual(bundle.checks, [
    { name: "test", status: "passed" },
    { name: "lint", status: "missing" },
  ]);
  assert.deepEqual(bundle.artifacts, [{ name: "app.apk", status: "stale" }]);
  assert.match(bundle.markdown, /Source revision: `a{40}`/);
  assert.match(bundle.markdown, /missing: lint/);
  assert.match(bundle.markdown, /stale: app\.apk/);
  assert.match(bundle.markdown, /Signer identity/);
});

test("review bundle rejects unverifiable source and non-HTTPS PR links", () => {
  assert.throws(() => createReviewerEvidenceBundle({ ...validInput, pullRequestUrl: "http://example.com/pr" }), /Invalid URL/);
  assert.throws(() => createReviewerEvidenceBundle({ ...validInput, sourceRevision: "main" }), /must match pattern/);
});
