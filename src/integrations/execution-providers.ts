import { z } from "zod";
import { runLoggedCommand } from "./command-output.js";

const executionRequestSchema = z.object({
  workItemId: z.uuid(),
  executable: z.string().trim().min(1).max(4_096).refine((value) => !value.includes("\0")),
  args: z.array(z.string().max(16_384).refine((value) => !value.includes("\0"))).max(256),
  workingDirectory: z.string().trim().min(1).max(4_096).refine((value) => !value.includes("\0")),
  timeoutMs: z.number().int().min(1).max(300_000),
}).strict();
const remoteResultSchema = z.object({
  exitCode: z.number().int(),
  timedOut: z.boolean().optional(),
  launchErrorCode: z.string().max(50).optional(),
  outputReference: z.string().max(2_000).optional(),
}).strict();
export type ExecutionRequest = z.infer<typeof executionRequestSchema>;
export type ExecutionProviderId = "local" | "remote";
export type ExecutionResult = {
  provider: ExecutionProviderId;
  outcome: "succeeded" | "failed" | "timed-out" | "unavailable";
  exitCode: number;
  outputReference?: string;
  outputFile?: string;
  lineCount?: number;
  launchErrorCode?: string;
};
export type ExecutionProvider = {
  id: ExecutionProviderId;
  execute(request: ExecutionRequest): Promise<ExecutionResult>;
};
export type ExecutionProviders = Partial<Record<ExecutionProviderId, ExecutionProvider>>;
export type RemoteExecutionTransport = (request: ExecutionRequest) => Promise<unknown>;

function outcome(exitCode: number, timedOut = false, launchErrorCode?: string): ExecutionResult["outcome"] {
  if (timedOut) return "timed-out";
  if (launchErrorCode) return "unavailable";
  return exitCode === 0 ? "succeeded" : "failed";
}

/** Runs an explicit argument-array command locally and retains its full output log. */
export function createLocalExecutionProvider(): ExecutionProvider {
  return {
    id: "local",
    async execute(value) {
      const request = executionRequestSchema.parse(value);
      const result = await runLoggedCommand({
        file: request.executable,
        args: request.args,
        cwd: request.workingDirectory,
        timeoutMs: request.timeoutMs,
        printTail: false,
      });
      return {
        provider: "local",
        outcome: outcome(result.exitCode, result.timedOut, result.launchErrorCode),
        exitCode: result.exitCode,
        outputFile: result.outputFile,
        lineCount: result.lineCount,
        ...(result.launchErrorCode ? { launchErrorCode: result.launchErrorCode } : {}),
      };
    },
  };
}

/** Adapts a host-owned remote transport; transport failures never fall back to local execution. */
export function createRemoteExecutionProvider(transport: RemoteExecutionTransport): ExecutionProvider {
  if (typeof transport !== "function") throw new Error("Remote execution transport is required");
  return {
    id: "remote",
    async execute(value) {
      const request = executionRequestSchema.parse(value);
      let response: unknown;
      try {
        response = await transport(request);
      } catch {
        throw new Error("Selected remote execution provider is unavailable; no fallback was attempted");
      }
      const result = remoteResultSchema.parse(response);
      return {
        provider: "remote",
        outcome: outcome(result.exitCode, result.timedOut, result.launchErrorCode),
        exitCode: result.exitCode,
        ...(result.outputReference ? { outputReference: result.outputReference } : {}),
        ...(result.launchErrorCode ? { launchErrorCode: result.launchErrorCode } : {}),
      };
    },
  };
}

/** Resolves only the requested provider; a missing adapter is an error, not a fallback. */
export function selectExecutionProvider(
  providerId: ExecutionProviderId,
  providers: ExecutionProviders,
): ExecutionProvider {
  const selectedId = z.enum(["local", "remote"]).parse(providerId);
  const provider = providers[selectedId];
  if (!provider || provider.id !== selectedId) {
    throw new Error(`Selected execution provider "${selectedId}" is unavailable; no fallback was attempted`);
  }
  return provider;
}
