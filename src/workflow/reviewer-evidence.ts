import { z } from "zod";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/i);
const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);
const evidenceInputSchema = z.object({
  pullRequestUrl: z.url({ protocol: /^https$/ }),
  sourceRevision: revision,
  sourceFingerprint: z.string().min(1).max(500),
  checks: z.array(z.object({ name: z.string().min(1).max(200), status: z.enum(["passed", "failed"]), sourceFingerprint: z.string().min(1).max(500) }).strict()).max(200),
  expectedChecks: z.array(z.string().min(1).max(200)).max(200),
  expectedArtifacts: z.array(z.string().min(1).max(200)).max(200),
  artifacts: z.array(z.object({ name: z.string().min(1).max(200), digest: sha256, sourceFingerprint: z.string().min(1).max(500) }).strict()).max(200),
  failures: z.array(z.string().min(1).max(2000)).max(100),
  unresolvedRisks: z.array(z.string().min(1).max(2000)).max(100),
}).strict();
export type ReviewerEvidenceBundleInput = z.input<typeof evidenceInputSchema>;
export type ReviewerEvidenceBundle = Readonly<{
  pullRequestUrl: string;
  sourceRevision: string;
  sourceFingerprint: string;
  checks: readonly Readonly<{ name: string; status: "passed" | "failed" | "missing" | "stale" }> [];
  artifacts: readonly Readonly<{ name: string; digest?: string; status: "verified-reference" | "missing" | "stale" }> [];
  failures: readonly string[];
  unresolvedRisks: readonly string[];
  markdown: string;
}>;

/** Builds a PR-linked evidence summary; source mismatches are labelled stale, never accepted silently. */
export function createReviewerEvidenceBundle(input: ReviewerEvidenceBundleInput): ReviewerEvidenceBundle {
  const parsed = evidenceInputSchema.parse(input);
  const checksByName = new Map(parsed.checks.map((check) => [check.name, check]));
  const checks = parsed.expectedChecks.map((name) => {
    const check = checksByName.get(name);
    return Object.freeze({ name, status: !check ? "missing" as const : check.sourceFingerprint !== parsed.sourceFingerprint ? "stale" as const : check.status });
  });
  const artifactsByName = new Map(parsed.artifacts.map((artifact) => [artifact.name, artifact]));
  const artifacts = parsed.expectedArtifacts.map((name) => {
    const artifact = artifactsByName.get(name);
    return Object.freeze({
      name,
      ...(artifact && artifact.sourceFingerprint === parsed.sourceFingerprint ? { digest: artifact.digest } : {}),
      status: !artifact ? "missing" as const : artifact.sourceFingerprint === parsed.sourceFingerprint ? "verified-reference" as const : "stale" as const,
    });
  });
  const markdown = [
    `# Reviewer evidence — ${parsed.pullRequestUrl}`,
    "",
    `Source revision: \`${parsed.sourceRevision}\``,
    `Source fingerprint: \`${parsed.sourceFingerprint}\``,
    "",
    "## Checks",
    ...(checks.length ? checks.map((check) => `- ${check.status}: ${check.name}`) : ["- missing: no check evidence supplied"]),
    "",
    "## Artifacts",
    ...(artifacts.length ? artifacts.map((artifact) => `- ${artifact.status}: ${artifact.name}${artifact.digest ? ` (sha256:${artifact.digest})` : ""}`) : ["- missing: no artifact evidence supplied"]),
    "",
    "## Failures",
    ...(parsed.failures.length ? parsed.failures.map((failure) => `- ${failure}`) : ["- none reported"]),
    "",
    "## Unresolved risks",
    ...(parsed.unresolvedRisks.length ? parsed.unresolvedRisks.map((risk) => `- ${risk}`) : ["- none reported"]),
  ].join("\n");
  return Object.freeze({
    pullRequestUrl: parsed.pullRequestUrl,
    sourceRevision: parsed.sourceRevision,
    sourceFingerprint: parsed.sourceFingerprint,
    checks: Object.freeze(checks),
    artifacts: Object.freeze(artifacts),
    failures: Object.freeze([...parsed.failures]),
    unresolvedRisks: Object.freeze([...parsed.unresolvedRisks]),
    markdown,
  });
}
