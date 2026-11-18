import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestIssueTriage } from "../src/workflow/issue-triage.js";

const target = { id: "new", title: "Crash when exporting Android APK", body: "Export crashes on release builds" };

test("issue triage explains category and related duplicate candidates without closing", () => {
  const result = suggestIssueTriage({ issue: target, duplicateThreshold: 0.2, lowConfidenceThreshold: 0.7, candidates: [
    { id: "same", title: "Crash when exporting Android APK", body: "Export crashes on release builds" },
    { id: "unrelated", title: "Add dark theme support", body: "Provide colors for settings" },
  ] });
  assert.equal(result.category, "bug");
  assert.ok(result.classificationConfidence >= 0.7);
  assert.deepEqual(result.classificationEvidence, ["crash"]);
  assert.equal(result.duplicates[0]?.id, "same");
  assert.equal(result.duplicates[0]?.similarity, 1);
  assert.equal(result.closureAuthorized, false);
});

test("issue triage marks low confidence and leaves duplicate decisions for humans", () => {
  const result = suggestIssueTriage({
    issue: { id: "new", title: "Investigate odd behavior" },
    candidates: [{ id: "old", title: "Investigate unusual behavior" }],
    duplicateThreshold: 0.1,
    lowConfidenceThreshold: 0.8,
  });
  assert.equal(result.category, "task");
  assert.equal(result.requiresHumanReview, true);
  assert.equal(result.duplicates[0]?.requiresHumanReview, true);
  assert.equal(result.closureAuthorized, false);
});
