import { realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { runTaskTrackerOperation, type TaskRecord, type TaskTrackerOptions } from "../src/integrations/task-tracker.js";

const requestSchema = z.object({ title: z.string().trim().min(1).max(200), description: z.string().max(10_000) }).strict();
const resultSchema = z.object({ id: z.string().min(1), title: z.string(), status: z.string(), statusCategory: z.string().optional(), url: z.string().optional() });
type Proposal = Readonly<{ operation: "create"; effect: "local-write"; repositoryPath: string; title: string; description: string }>;
type Policy = (proposal: Proposal) => Promise<"allow" | "deny" | "unknown">;

/** Host-owned policy and executor must be trusted; the agent supplies only request data. */
export async function createAuthorizedTaskHost(options: {
  repositoryPath: string;
  authorize: Policy;
  policyTimeoutMs: number;
  execute?: (operation: "create", options: TaskTrackerOptions) => Promise<TaskRecord>;
}) {
  if (!Number.isInteger(options.policyTimeoutMs) || options.policyTimeoutMs < 1) throw new Error("Policy timeout must be a positive integer");
  const repositoryPath = await realpath(options.repositoryPath);
  const execute = options.execute ?? runTaskTrackerOperation;
  return async (request: unknown): Promise<TaskRecord> => {
    const input = requestSchema.parse(request);
    const proposal: Proposal = Object.freeze({ operation: "create", effect: "local-write", repositoryPath, ...input });
    const timeout = new AbortController();
    try {
      const decision = await Promise.race([
        Promise.resolve().then(() => options.authorize(proposal)),
        delay(options.policyTimeoutMs, undefined, { signal: timeout.signal }).then(() => { throw new Error("Authorization policy timed out"); }),
      ]);
      if (decision !== "allow") throw new Error("Task creation was not authorized");
    } finally {
      timeout.abort();
    }
    const result = await execute("create", { repositoryPath, provider: "beads", title: input.title, description: input.description });
    return resultSchema.parse(result);
  };
}
