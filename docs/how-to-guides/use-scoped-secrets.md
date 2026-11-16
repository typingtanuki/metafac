# Use secrets for an authorized command

`runSecretCommand` is a host-side integration for commands that need a credential. The host supplies a `HostSecretProvider`; Metafac has no default vault, does not decide authorization, and does not expose this operation as a workflow Action or agent tool.

The example assumes that `repositoryPath` identifies the selected checkout and `operatorVault` is a host-owned vault client.

```ts
import { runSecretCommand, type HostSecretProvider } from "metafac/integrations/secret-command";

const provider: HostSecretProvider = {
  async getAuthorizedSecret(request) {
    const allowed = request.operation.id === "publish-npm" &&
      request.operation.purpose === "Publish the reviewed package" &&
      request.operation.repositoryPath === repositoryPath &&
      request.command.file === "npm" &&
      request.command.cwd === repositoryPath &&
      request.command.args.length === 2 &&
      request.command.args[0] === "publish" &&
      request.command.args[1] === "--provenance" &&
      request.secretName === "npm-publish-token" &&
      request.environmentVariable === "NPM_TOKEN";
    if (!allowed) return undefined;
    return operatorVault.read("npm-publish-token");
  },
};

const result = await runSecretCommand({
  operation: {
    id: "publish-npm",
    purpose: "Publish the reviewed package",
    repositoryPath,
  },
  file: "npm",
  args: ["publish", "--provenance"],
  cwd: repositoryPath,
  secrets: [{ name: "npm-publish-token", environmentVariable: "NPM_TOKEN" }],
}, provider);
if (result.timedOut || result.exitCode !== 0) throw new Error("Package publish failed");
```

The provider is the authorization boundary: validate the exact operation, command, repository, secret name, and environment-variable binding before reading from an operator-controlled vault. Return `undefined` to deny. Provider errors are replaced with a generic error so provider messages cannot accidentally disclose a value. The example is a policy shape, not a vault implementation.

The adapter runs without a shell, passes secret values only through explicitly named child environment variables, and starts with a minimal environment (`PATH` plus required Windows runtime variables). It never returns secret values, stdout/stderr, or a retained log; process output is discarded. Results contain only an exit code, timeout status, and optional launch error code. A caller may retain that status, but must not place provider values in workflow metadata, prompts, command arguments, logs, or artifacts.

Secret values are limited to 32,768 characters. Bindings cannot replace `PATH` or the platform's required Windows process variables.

This is not a sandbox and output suppression is not a complete security boundary. The authorized process and its descendants can read the injected variables and may transmit or write them elsewhere. A process can also leak secrets through files, network requests, exit behavior, or other side channels. JavaScript cannot guarantee erasure of immutable strings from memory. Do not rely on redaction to make an unauthorized command safe; authorize the executable and arguments, minimize secret scope and lifetime, and use a dedicated low-privilege execution environment where stronger isolation is required.
