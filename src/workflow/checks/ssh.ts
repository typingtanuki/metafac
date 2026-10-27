import type { Check } from "../types.js";
import { checkSshReadiness, type SshTargetOptions } from "../../integrations/ssh.js";

export const sshReadinessCheck: Check<SshTargetOptions> = {
  name: "SSH host is ready",
  description: "Verifies a batch-mode SSH connection using strict host-key checks and existing SSH configuration or agent credentials.",
  async check(options) {
    const { context, ...targetOptions } = options;
    void context;
    try {
      await checkSshReadiness(targetOptions);
      return true;
    } catch (error) {
      return error instanceof Error ? error.message : "SSH readiness check failed";
    }
  },
};
