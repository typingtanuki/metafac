export type TestAttempt = Readonly<{ attempt: number; outcome: "passed" | "failed"; startedAt: string; durationMs: number; failure?: string }>;
export type TestHistory = Readonly<{ testId: string; environmentId: string; attempts: readonly TestAttempt[] }>;
export type TestHistoryResult = Readonly<{ testId: string; environmentId: string; status: "passed" | "failed" | "flaky" | "unknown"; attempts: readonly TestAttempt[] }>;

/** Retains every attempt; a retry pass after a failure is classified flaky, never cleanly passed. */
export function summarizeTestHistory(history: TestHistory): TestHistoryResult {
  if (!history.testId.trim() || !history.environmentId.trim()) throw new Error("Test identity and environment ID are required");
  if (history.attempts.length > 100) throw new Error("Test attempt history exceeds the 100-attempt limit");
  const attempts = history.attempts.map((attempt, index) => {
    if (attempt.attempt !== index + 1) throw new Error("Test attempts must be ordered and numbered consecutively");
    if (!Number.isFinite(attempt.durationMs) || attempt.durationMs < 0) throw new Error("Test attempt duration must be finite and non-negative");
    if (!Number.isFinite(Date.parse(attempt.startedAt))) throw new Error("Test attempt start time must be valid");
    if (attempt.outcome === "failed" && !attempt.failure?.trim()) throw new Error("Failed test attempts must retain failure evidence");
    return Object.freeze({ ...attempt });
  });
  const hasPassed = attempts.some((attempt) => attempt.outcome === "passed");
  const hasFailed = attempts.some((attempt) => attempt.outcome === "failed");
  const status = hasPassed && hasFailed ? "flaky" : hasPassed ? "passed" : hasFailed ? "failed" : "unknown";
  return Object.freeze({ testId: history.testId, environmentId: history.environmentId, status, attempts: Object.freeze(attempts) });
}
