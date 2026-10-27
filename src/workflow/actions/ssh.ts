import type { Action } from "../types.js";
import { copyFileFromRemote, copyFileToRemote, executeRemoteCommand, type RemoteCommandOptions, type SshTransferOptions } from "../../integrations/ssh.js";

const SSH_RESULT = "sshRemoteCommandResult";

export const runRemoteCommandAction: Action<RemoteCommandOptions> = {
  name: "Run remote command",
  description: "Runs an explicit command on a declared SSH host without logging its output or credentials.",
  async execute(options) {
    const { context, ...remoteOptions } = options;
    const result = await executeRemoteCommand(remoteOptions);
    context.metadata.set(SSH_RESULT, result);
  },
};

export const copyFileToRemoteAction: Action<SshTransferOptions> = {
  name: "Copy file to remote host",
  description: "Uploads a local file to an absolute, validated POSIX or Windows drive path on a declared SSH host.",
  async execute(options) {
    const { context, ...transferOptions } = options;
    void context;
    await copyFileToRemote(transferOptions);
  },
};

export const copyFileFromRemoteAction: Action<SshTransferOptions> = {
  name: "Copy file from remote host",
  description: "Downloads a file from an absolute, validated POSIX or Windows drive path on a declared SSH host.",
  async execute(options) {
    const { context, ...transferOptions } = options;
    void context;
    await copyFileFromRemote(transferOptions);
  },
};
