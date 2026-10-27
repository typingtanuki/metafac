import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { copyFileFromRemote, copyFileToRemote, executeRemoteCommand, type RemoteCommandOptions, type SshTransferOptions } from "../../integrations/ssh.js";

const contextSchema = z.object({});
const remoteInputSchema = z.object({ host: z.string(), username: z.string().optional(), port: z.number().optional(), timeoutMs: z.number().optional(), command: z.string() });
const transferInputSchema = z.object({ host: z.string(), username: z.string().optional(), port: z.number().optional(), timeoutMs: z.number().optional(), localPath: z.string(), remotePath: z.string() });
const SSH_RESULT = "sshRemoteCommandResult";

export const runRemoteCommandAction: Action<RemoteCommandOptions, typeof remoteInputSchema, typeof contextSchema> = {
  id: "run-remote-command",
  inputSchema: remoteInputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Run remote command", summary: "Runs an SSH command.", description: "Runs an explicit command on a declared SSH host without logging its output or credentials.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: ["ssh"] };
  },
  async run(options, _context, runtime) {
    if (!runtime) throw new Error("Run remote command requires workflow runtime context");
    runtime.workflowContext.metadata.set(SSH_RESULT, await executeRemoteCommand({ ...options, timeoutMs: options.timeoutMs }));
    return null;
  },
};

export const copyFileToRemoteAction: Action<SshTransferOptions, typeof transferInputSchema, typeof contextSchema> = {
  id: "copy-file-to-remote",
  inputSchema: transferInputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Copy file to remote host", summary: "Uploads a file over SSH.", description: "Uploads a local file to an absolute, validated POSIX or Windows drive path on a declared SSH host.", resultSchema: { type: "null" }, effects: ["remote-write"], credentials: [], requiredTools: ["scp"] };
  },
  async run(options) {
    await copyFileToRemote(options);
    return null;
  },
};

export const copyFileFromRemoteAction: Action<SshTransferOptions, typeof transferInputSchema, typeof contextSchema> = {
  id: "copy-file-from-remote",
  inputSchema: transferInputSchema,
  contextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Copy file from remote host", summary: "Downloads a file over SSH.", description: "Downloads a file from an absolute, validated POSIX or Windows drive path on a declared SSH host.", resultSchema: { type: "null" }, effects: ["network-read"], credentials: [], requiredTools: ["scp"] };
  },
  async run(options) {
    await copyFileFromRemote(options);
    return null;
  },
};
