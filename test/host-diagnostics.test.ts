import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectHostDiagnosticsAction, getHostDiagnostics, HOST_DIAGNOSTICS, processCountCheck } from "../src/integrations/host-diagnostics.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { hostDiagnosticsWorkflow } from "../examples/host-diagnostics-workflow.js";

function workflowContext(): WorkflowContext {
  return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("host diagnostics use fixed argument-safe commands and support pure process-count checks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-host-diag-"));
  const bin = join(directory, "bin");
  const log = join(directory, "args.json");
  await mkdir(bin);
  await writeFile(join(bin, "ps"), `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.PS_TEST_ARGS, JSON.stringify(process.argv.slice(2)));
process.stdout.write("1 init\\n42 node\\n");
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  process.env.PS_TEST_ARGS = log;
  try {
    const diagnostics = await getHostDiagnostics();
    assert.deepEqual(diagnostics.processes, [{ pid: 1, name: "init" }, { pid: 42, name: "node" }]);
    assert.deepEqual(JSON.parse(await readFile(log, "utf8")), ["-eo", "pid=,comm="]);
    assert.ok(diagnostics.resources.cpuCount > 0);

    const context = workflowContext();
    await collectHostDiagnosticsAction.execute({ context });
    const stored = context.metadata.get(HOST_DIAGNOSTICS);
    const checkContext = { ...context, metadata: context.metadata };
    assert.equal(processCountCheck.check({ context: checkContext, maximumProcesses: 2 }), true);
    assert.match(String(processCountCheck.check({ context: checkContext, maximumProcesses: 1 })), /2 processes exceed the limit/);
    assert.equal(context.metadata.get(HOST_DIAGNOSTICS), stored);
    assert.match(String(processCountCheck.check({ context: checkContext, maximumProcesses: 0 })), /positive safe integer/);
    assert.equal(hostDiagnosticsWorkflow.steps.length, 2);
  } finally {
    process.env.PATH = originalPath;
    delete process.env.PS_TEST_ARGS;
    await rm(directory, { recursive: true, force: true });
  }
});

test("host diagnostic command failures are surfaced without leaking stderr", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-host-diag-failure-"));
  const bin = join(directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "ps"), `#!/usr/bin/env node
process.stderr.write("secret process argument");
process.exit(1);
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath}`;
  try {
    await assert.rejects(getHostDiagnostics(), (error: Error) => {
      assert.match(error.message, /Host process diagnostic failed/);
      assert.doesNotMatch(error.message, /secret process argument/);
      return true;
    });
    const context = workflowContext();
    await assert.rejects(async () => collectHostDiagnosticsAction.execute({ context }), /Host process diagnostic failed/);
    assert.equal(context.metadata.has(HOST_DIAGNOSTICS), false);
  } finally {
    process.env.PATH = originalPath;
    await rm(directory, { recursive: true, force: true });
  }
});
