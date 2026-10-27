import { z } from "zod";
import { checkSshReadiness, type SshTargetOptions } from "../../integrations/ssh.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({
  host: z.string(),
  username: z.string().optional(),
  port: z.number().optional(),
  timeoutMs: z.number().optional(),
});
const contextSchema = z.object({});

export const sshReadinessCheck: Check<SshTargetOptions, typeof inputSchema, typeof contextSchema> = {
  id: "ssh-readiness",
  inputSchema,
  contextSchema,
  describe: () => checkMetadata(
    "SSH host is ready",
    "Verifies a batch-mode SSH connection using strict host-key checks and existing SSH configuration or agent credentials.",
    "Verifies SSH connectivity in batch mode with strict host-key checks and existing SSH configuration or agent credentials.",
    ["network-read", "local-execution"],
  ),
  async evaluate(options) {
    try {
      await checkSshReadiness(options);
      return true;
    } catch (error) {
      return error instanceof Error ? error.message : "SSH readiness check failed";
    }
  },
};
