export type ReviewRiskCategory = "api" | "dependency" | "security" | "release";
export type ReviewDepth = "standard" | "elevated" | "deep";
export type ReviewRiskPolicy = Readonly<{ elevatedAt?: number; deepAt?: number }>;
export type ReviewRisk = Readonly<{
  score: number;
  depth: ReviewDepth;
  categories: readonly ReviewRiskCategory[];
  explanations: readonly string[];
  mergeAuthorization: "none";
}>;

const CATEGORY_WEIGHTS: Readonly<Record<ReviewRiskCategory, number>> = Object.freeze({ api: 2, dependency: 2, security: 3, release: 3 });
const RISK_RULES: readonly Readonly<{ category: ReviewRiskCategory; pattern: RegExp; explanation: string }>[] = [
  { category: "api", pattern: /(^|\/)(api-reports|exports|public-api)(\/|\.|$)|(^|\/)src\/plugins\/types\.ts$/i, explanation: "Public API surface changed." },
  { category: "dependency", pattern: /(^|\/)(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|gradle\.lockfile|libs\.versions\.toml|Cargo\.lock|go\.sum|packages\.lock\.json)$/i, explanation: "Dependency manifest or lockfile changed." },
  { category: "security", pattern: /(^|\/)[^/]*(auth|security|crypto|credential|secret|permission|sandbox|signature)[^/]*(\/|$)/i, explanation: "Security-sensitive path changed." },
  { category: "release", pattern: /(^|\/)[^/]*(release|publish|deploy|signing|provenance)[^/]*(\/|$)/i, explanation: "Release, publication, deployment, or signing path changed." },
];

/** Scores review depth from changed paths only; it never approves or authorizes a merge. */
export function classifyReviewRisk(changedFiles: readonly string[], policy: ReviewRiskPolicy = {}): ReviewRisk {
  if (!Array.isArray(changedFiles) || changedFiles.length > 10_000) throw new Error("Review risk requires at most 10000 changed paths");
  const elevatedAt = policy.elevatedAt ?? 2;
  const deepAt = policy.deepAt ?? 5;
  if (!Number.isSafeInteger(elevatedAt) || elevatedAt < 1 || elevatedAt > 100 || !Number.isSafeInteger(deepAt) || deepAt < elevatedAt || deepAt > 200) {
    throw new Error("Review risk thresholds must be integers from 1 to 100/200 with deepAt >= elevatedAt");
  }
  const categories = new Set<ReviewRiskCategory>();
  for (const path of changedFiles) {
    if (typeof path !== "string" || !path.trim() || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) {
      throw new Error("Review risk paths must be non-empty repository-relative paths");
    }
    for (const rule of RISK_RULES) if (rule.pattern.test(path)) categories.add(rule.category);
  }
  const ordered = [...categories].sort();
  const score = ordered.reduce((total, category) => total + CATEGORY_WEIGHTS[category], 0);
  const depth: ReviewDepth = score >= deepAt ? "deep" : score >= elevatedAt ? "elevated" : "standard";
  const explanations = ordered.map((category) => RISK_RULES.find((rule) => rule.category === category)!.explanation);
  if (explanations.length === 0) explanations.push("No configured high-impact path patterns matched.");
  return Object.freeze({ score, depth, categories: Object.freeze(ordered), explanations: Object.freeze(explanations), mergeAuthorization: "none" });
}
