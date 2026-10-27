import type { Workflow } from "../src/workflow/types.js";
import { copyFileFromRemoteAction, copyFileToRemoteAction, runRemoteCommandAction } from "../src/workflow/actions/ssh.js";
import { sshReadinessCheck } from "../src/workflow/checks/ssh.js";
import type { RemoteCommandOptions, SshTransferOptions } from "../src/integrations/ssh.js";

type Options = RemoteCommandOptions & SshTransferOptions;

export const sshWorkflow: Workflow<Options> = {
  name: "Operate on a declared SSH host",
  description: "Verifies the connection, runs a remote command, and transfers files without changing SSH credentials or host-key policy.",
  startStep: "Check SSH readiness",
  steps: [
    {
      name: "Check SSH readiness",
      description: "Verify the declared host is reachable using strict host-key verification.",
      preExecutionGate: sshReadinessCheck,
      next: "Run remote command",
    },
    {
      name: "Run remote command",
      description: "Run the explicitly supplied command on the remote host.",
      action: runRemoteCommandAction,
      next: "Upload file",
    },
    {
      name: "Upload file",
      description: "Copy the selected local file to the remote path.",
      action: copyFileToRemoteAction,
      next: "Download file",
    },
    {
      name: "Download file",
      description: "Copy the selected remote file to the local path.",
      action: copyFileFromRemoteAction,
    },
  ],
};
