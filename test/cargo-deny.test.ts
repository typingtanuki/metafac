import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import {
  createCargoDenyCommand,
  runCargoDenyChecks,
  type CargoDenyRuntime,
} from "../src/integrations/cargo-deny.js";
import type { CommandOutput } from "../src/integrations/command-output.js";
import { CARGO_DENY_RESULTS, createCargoDenyStep } from "../src/workflow/steps/code/cargo-deny.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const commandOutput = (fields: Partial<CommandOutput> = {}): CommandOutput => ({
  exitCode: 0,
  outputFile: "/tmp/cargo-deny.log",
  lineCount: 1,
  tail: ["checks passed"],
  ...fields,
});

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-cargo-deny-"));
  await writeFile(join(root, "Cargo.toml"), "[workspace]\nmembers = []\n");
  await writeFile(join(root, "deny.toml"), "[licenses]\nallow = [\"MIT\"]\n");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

function workflowContext(): WorkflowContext {
  return { id: "cargo-deny", workflowName: "Rust dependency policy", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("builds cargo-deny commands for only selected checks with an explicit config and locked workspace", async () => {
  const root = await repository();
  try {
    const command = await createCargoDenyCommand({ repositoryPath: root, checks: ["licenses", "sources", "bans"] });
    assert.deepEqual(command, {
      file: "cargo",
      args: ["deny", "--manifest-path", join(root, "Cargo.toml"), "--config", join(root, "deny.toml"), "--workspace", "--locked", "--color", "never", "check", "licenses", "sources", "bans"],
      checks: ["licenses", "sources", "bans"],
      manifestPath: join(root, "Cargo.toml"),
      configPath: join(root, "deny.toml"),
      cwd: root,
      timeoutMs: 120_000,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("includes RustSec advisories only when selected and honors explicit nested policy config", async () => {
  const root = await repository();
  try {
    const nested = join(root, "crates", "service");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "Cargo.toml"), "[package]\nname = \"service\"\nversion = \"0.1.0\"\nedition = \"2021\"\n");
    await writeFile(join(nested, "policy.toml"), "[advisories]\n");
    const command = await createCargoDenyCommand({
      repositoryPath: root,
      manifestPath: "crates/service/Cargo.toml",
      configPath: "crates/service/policy.toml",
      checks: ["advisories"],
    });
    assert.deepEqual(command.args.slice(-2), ["check", "advisories"]);
    assert.equal(command.configPath, join(nested, "policy.toml"));
    assert.ok(command.args.includes("--locked"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects missing policy, unsafe paths, empty or duplicate check selections, and invalid timeouts", async () => {
  const root = await repository();
  try {
    await rm(join(root, "deny.toml"));
    await assert.rejects(createCargoDenyCommand({ repositoryPath: root, checks: ["licenses"] }), /config was not found/u);
    await assert.rejects(createCargoDenyCommand({ repositoryPath: root, configPath: "../outside.toml", checks: ["licenses"] }), /stay inside the repository/u);
    await assert.rejects(createCargoDenyCommand({ repositoryPath: root, checks: [] }), /Select one or more/u);
    await assert.rejects(createCargoDenyCommand({ repositoryPath: root, checks: ["bans", "bans"] }), /must not contain duplicates/u);
    await writeFile(join(root, "deny.toml"), "[licenses]\n");
    await assert.rejects(runCargoDenyChecks({ repositoryPath: root, checks: ["sources"], timeoutMs: 300_001 }), /timeout must be/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("returns bounded command evidence for failures and recognizes a missing cargo-deny subcommand", async () => {
  const root = await repository();
  try {
    const runtime: CargoDenyRuntime = { async run(options) {
      assert.equal(options.file, "cargo");
      assert.equal(options.cwd, root);
      assert.equal(options.printTail, false);
      return commandOutput({ exitCode: 4, tail: ["licenses FAILED"] });
    } };
    const failed = await runCargoDenyChecks({ repositoryPath: root, checks: ["licenses"] }, runtime);
    assert.equal(failed.passed, false);
    assert.equal(failed.exitCode, 4);
    assert.match(failed.failure ?? "", /Cargo Deny checks failed/u);
    assert.equal(failed.outputFile, "/tmp/cargo-deny.log");

    const missing = await runCargoDenyChecks({ repositoryPath: root, checks: ["bans"] }, {
      async run() { return commandOutput({ exitCode: 101, tail: ["error: no such command: `deny`"] }); },
    });
    assert.equal(missing.passed, false);
    assert.match(missing.failure ?? "", /cargo-deny is not installed/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow step records source-stable results and fails on selected policy findings", async () => {
  const root = await repository();
  try {
    const context = workflowContext();
    const step = createCargoDenyStep({ checks: ["licenses", "bans"] }, {
      async run() { return commandOutput({ exitCode: 4, tail: ["licenses FAILED"] }); },
    });
    await assert.rejects(Promise.resolve(invokeAction(step.action!, { repositoryPath: root }, context)), /Cargo Deny checks failed/u);
    const results = context.metadata.get(CARGO_DENY_RESULTS) as Array<{ passed: boolean; sourceStable: boolean; checks: string[] }>;
    assert.equal(results.length, 1);
    assert.equal(results[0]!.passed, false);
    assert.equal(results[0]!.sourceStable, true);
    assert.deepEqual(results[0]!.checks, ["licenses", "bans"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("workflow step fails when repository source changes during checks", async () => {
  const root = await repository();
  try {
    const context = workflowContext();
    const step = createCargoDenyStep({ checks: ["sources"] }, {
      async run() {
        await writeFile(join(root, "dependency-note.txt"), "changed during scan");
        return commandOutput();
      },
    });
    await assert.rejects(Promise.resolve(invokeAction(step.action!, { repositoryPath: root }, context)), /changed the source tree/u);
    const results = context.metadata.get(CARGO_DENY_RESULTS) as Array<{ passed: boolean; sourceStable: boolean }>;
    assert.equal(results[0]!.passed, false);
    assert.equal(results[0]!.sourceStable, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
