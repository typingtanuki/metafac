import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import { runSecretCommand, type SecretAccessRequest } from "../src/integrations/secret-command.js";

const root = await mkdtemp(join(tmpdir(), "factory-secret-command-"));
after(() => rm(root, { recursive: true, force: true }));

const operation = { id: "publish-artifact", purpose: "Publish the selected package", repositoryPath: root };
const binding = { name: "registry-token", environmentVariable: "FACTORY_REGISTRY_TOKEN" };

test("authorized secrets reach only the selected child environment and no output is retained", async () => {
  const markerPath = join(root, "observed.json");
  const scriptPath = join(root, "inspect.mjs");
  const secret = "secret-value-that-must-not-appear-in-arguments-or-results";
  const ambientName = "FACTORY_UNBOUND_TEST_SECRET";
  const previousAmbient = process.env[ambientName];
  process.env[ambientName] = "ambient-value-must-not-be-forwarded";
  await writeFile(scriptPath, [
    "import { writeFile } from 'node:fs/promises';",
    "const secret = process.env[process.argv[3]];",
    "await writeFile(process.argv[2], JSON.stringify({ secret, ambient: process.env.FACTORY_UNBOUND_TEST_SECRET ?? null, args: process.argv.slice(2) }));",
    "process.stdout.write(secret ?? 'missing');",
    "process.stderr.write(secret ?? 'missing');",
  ].join("\n"));
  let request: SecretAccessRequest | undefined;
  try {
    const result = await runSecretCommand({
      operation,
      file: process.execPath,
      args: [scriptPath, markerPath, binding.environmentVariable],
      cwd: root,
      secrets: [binding],
    }, {
      getAuthorizedSecret: async (access) => {
        request = access;
        return secret;
      },
    });
    const childEvidence = JSON.parse(await readFile(markerPath, "utf8")) as { secret: string; ambient: string | null; args: string[] };
    assert.deepEqual(result, { exitCode: 0, timedOut: false });
    assert.equal(childEvidence.secret, secret);
    assert.equal(childEvidence.ambient, null);
    assert.ok(!childEvidence.args.includes(secret));
    assert.equal(request?.operation.id, operation.id);
    assert.equal(request?.operation.repositoryPath, root);
    assert.deepEqual(request?.command.args, [scriptPath, markerPath, binding.environmentVariable]);
    assert.ok(!JSON.stringify(request).includes(secret));
    assert.ok(!("stdout" in result));
    assert.ok(!("stderr" in result));
    assert.ok(!("outputFile" in result));
  } finally {
    if (previousAmbient === undefined) delete process.env[ambientName];
    else process.env[ambientName] = previousAmbient;
  }
});

test("provider denial or failure rejects before the command starts without exposing provider errors", async () => {
  const denied = runSecretCommand({ operation, file: "/missing-secret-command", args: [], cwd: root, secrets: [binding] }, {
    getAuthorizedSecret: async () => undefined,
  });
  await assert.rejects(denied, /Secret provider denied/);

  const providerErrorSecret = "provider-error-secret-value";
  await assert.rejects(runSecretCommand({ operation, file: process.execPath, args: ["-e", "process.exit(0)"], cwd: root, secrets: [binding] }, {
    getAuthorizedSecret: async () => { throw new Error(providerErrorSecret); },
  }), (error: Error) => {
    assert.match(error.message, /failed to authorize or resolve/);
    assert.ok(!error.message.includes(providerErrorSecret));
    return true;
  });
});

// Exercise a real child-process timeout; fake timers cannot stop an OS process.

test("secret command timeout is bounded and returns status without output", async () => {
  const result = await runSecretCommand({
    operation,
    file: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    cwd: root,
    secrets: [binding],
    timeoutMs: 100,
  }, { getAuthorizedSecret: async () => "short-lived-token" });
  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(Object.keys(result).sort(), ["exitCode", "timedOut"]);
});

test("secret command rejects invalid bindings and reports executable launch failure without output", async () => {
  const options = { operation, file: process.execPath, args: [], cwd: root, secrets: [binding] };
  await assert.rejects(runSecretCommand({ ...options, secrets: [] }, { getAuthorizedSecret: async () => "secret" }), /requires 1 to/);
  await assert.rejects(runSecretCommand({ ...options, secrets: [binding, binding] }, { getAuthorizedSecret: async () => "secret" }), /must be unique/);
  await assert.rejects(runSecretCommand({ ...options, secrets: [binding, { name: "another", environmentVariable: binding.environmentVariable.toLowerCase() }] }, { getAuthorizedSecret: async () => "secret" }), /must be unique/);
  await assert.rejects(runSecretCommand({ ...options, secrets: [{ name: "bad", environmentVariable: "has-space" }] }, { getAuthorizedSecret: async () => "secret" }), /must be valid/);
  await assert.rejects(runSecretCommand({ ...options, secrets: [{ name: "bad", environmentVariable: "PATH" }] }, { getAuthorizedSecret: async () => "secret" }), /cannot replace a runtime environment variable/);
  await assert.rejects(runSecretCommand(options, { getAuthorizedSecret: async () => "x".repeat(32_769) }), /invalid value/);

  const result = await runSecretCommand({ ...options, file: join(root, "not-installed") }, { getAuthorizedSecret: async () => "secret" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.launchErrorCode, "ENOENT");
  assert.equal("outputFile" in result, false);
});
