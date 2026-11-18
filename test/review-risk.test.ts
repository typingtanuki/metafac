import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyReviewRisk } from "../src/workflow/review-risk.js";

test("review risk explains high-impact paths and selects configured depth without granting merge authority", () => {
  const risk = classifyReviewRisk([
    "src/plugins/types.ts",
    "pnpm-lock.yaml",
    "src/security/credentials.ts",
    "src/release/publish.ts",
  ]);
  assert.equal(risk.depth, "deep");
  assert.deepEqual(risk.categories, ["api", "dependency", "release", "security"]);
  assert.equal(risk.explanations.length, 4);
  assert.equal(risk.mergeAuthorization, "none");
  assert.equal(classifyReviewRisk(["src/plugins/types.ts"], { elevatedAt: 1, deepAt: 3 }).depth, "elevated");
});

test("review risk rejects invalid paths and policy thresholds", () => {
  assert.throws(() => classifyReviewRisk(["../outside"]), /repository-relative/);
  assert.throws(() => classifyReviewRisk(["/absolute"]), /repository-relative/);
  assert.throws(() => classifyReviewRisk([], { elevatedAt: 5, deepAt: 4 }), /thresholds/);
  assert.throws(() => classifyReviewRisk([], { deepAt: 201 }), /thresholds/);
});
