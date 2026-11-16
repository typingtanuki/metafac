import { workingTreeFingerprint } from "../../integrations/source-snapshot.js";

/** Rejects results when repository source changes while an operation is running. */
export async function withStableSource<T>(repositoryPath: string, operation: () => Promise<T>): Promise<{ result: T; sourceFingerprint: string }> {
  const before = await workingTreeFingerprint(repositoryPath);
  const result = await operation();
  if (before !== await workingTreeFingerprint(repositoryPath)) {
    throw new Error("Source tree changed during execution; discard the result and rerun against a stable snapshot");
  }
  return { result, sourceFingerprint: before };
}
