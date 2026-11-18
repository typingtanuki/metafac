export type RetainedArtifact = Readonly<{
  id: string;
  createdAt: string;
  active: boolean;
  requiredForRelease: boolean;
  referencedByActiveRun: boolean;
}>;
export type ArtifactRetentionPolicy = Readonly<{ retentionMs: number; now?: string }>;
export type ArtifactCleanupPlan = Readonly<{
  eligibleArtifactIds: readonly string[];
  retained: Readonly<Record<string, "not-expired" | "active" | "release-evidence" | "active-reference">>;
}>;

/** Plans age-based cleanup while protecting artifacts needed by active or release-critical work. */
export function planArtifactCleanup(artifacts: readonly RetainedArtifact[], policy: ArtifactRetentionPolicy): ArtifactCleanupPlan {
  if (!Number.isSafeInteger(policy.retentionMs) || policy.retentionMs < 0) throw new Error("Artifact retentionMs must be a non-negative safe integer");
  const now = Date.parse(policy.now ?? new Date().toISOString());
  if (!Number.isFinite(now)) throw new Error("Artifact cleanup time must be a valid timestamp");
  const ids = new Set<string>();
  const eligibleArtifactIds: string[] = [];
  const retained: Record<string, "not-expired" | "active" | "release-evidence" | "active-reference"> = {};
  for (const artifact of artifacts) {
    if (typeof artifact.id !== "string" || !artifact.id.trim() || ids.has(artifact.id)) throw new Error("Artifact IDs must be non-empty and unique");
    ids.add(artifact.id);
    const createdAt = Date.parse(artifact.createdAt);
    if (!Number.isFinite(createdAt) || createdAt > now) throw new Error(`Artifact ${artifact.id} has an invalid creation time`);
    const protectedReason = artifact.active ? "active" : artifact.referencedByActiveRun ? "active-reference" : artifact.requiredForRelease ? "release-evidence" : undefined;
    if (protectedReason) retained[artifact.id] = protectedReason;
    else if (now - createdAt < policy.retentionMs) retained[artifact.id] = "not-expired";
    else eligibleArtifactIds.push(artifact.id);
  }
  return Object.freeze({ eligibleArtifactIds: Object.freeze(eligibleArtifactIds), retained: Object.freeze(retained) });
}
