import assert from "node:assert/strict";
import test from "node:test";
import { checkProcessCount, getHostDiagnostics, parseHostProcessList } from "../src/integrations/host-diagnostics.js";
import { collectHostDiagnosticsAction, HOST_DIAGNOSTICS } from "../src/workflow/actions/host-diagnostics.js";
import { processCountCheck } from "../src/workflow/checks/host-diagnostics.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { hostDiagnosticsWorkflow } from "../examples/host-diagnostics-workflow.js";
import { invokeAction, invokeCheck } from "./workflow-contract-helpers.js";
function workflowContext(): WorkflowContext {
  return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("host diagnostics select native process tools and parse POSIX and Windows formats", async () => {
  const calls: Array<{ program: string; args: string[]; options: { timeout: number; maxBuffer: number; windowsHide: true } }> = [];
  const linux = await getHostDiagnostics(async (program, args, options) => {
    calls.push({ program, args, options });
    return { stdout: "1 init\n42 node\n" };
  }, "linux");
  assert.deepEqual(linux.processes, [{ pid: 1, name: "init" }, { pid: 42, name: "node" }]);
  assert.deepEqual(calls[0], { program: "ps", args: ["-eo", "pid=,comm="], options: { timeout: 5_000, maxBuffer: 1024 * 1024, windowsHide: true } });

  const windows = await getHostDiagnostics(async (program, args, options) => {
    calls.push({ program, args, options });
    return { stdout: '"System Idle Process","0","Services","0","8 K"\n"node.exe","42","Console","1","12,345 K"\n' };
  }, "win32");
  assert.deepEqual(windows.processes, [{ pid: 0, name: "System Idle Process" }, { pid: 42, name: "node.exe" }]);
  assert.equal(calls[1]!.program, "tasklist.exe");
  assert.deepEqual(calls[1]!.args, ["/FO", "CSV", "/NH"]);
  assert.deepEqual(parseHostProcessList('"pwsh.exe","100","Console","1","1 K"', "win32"), [{ pid: 100, name: "pwsh.exe" }]);
  assert.throws(() => parseHostProcessList("bad output", "win32"), /invalid output/);
  assert.ok(linux.resources.cpuCount > 0 && windows.resources.totalMemoryBytes > 0);
});

test("host diagnostic success works on the current OS and failures do not leak stderr", async () => {
  const diagnostics = await getHostDiagnostics();
  assert.ok(diagnostics.processes.length > 0);
  assert.ok(diagnostics.processes.every(({ pid, name }) => Number.isSafeInteger(pid) && name.length > 0));
  assert.equal(checkProcessCount(diagnostics, Number.MAX_SAFE_INTEGER), true);
  assert.match(String(checkProcessCount({ ...diagnostics, processes: [{ pid: 1, name: "node" }] }, 0)), /positive safe integer/);
  assert.match(String(checkProcessCount(undefined, 1)), /not been collected/);
  assert.match(String(checkProcessCount({ ...diagnostics, processes: [{ pid: 1, name: "node" }, { pid: 2, name: "shell" }] }, 1)), /exceed the limit of 1/);

  const context = workflowContext();
  await invokeAction(collectHostDiagnosticsAction, {}, context);
  const stored = context.metadata.get(HOST_DIAGNOSTICS);
  assert.equal(invokeCheck(processCountCheck, { maximumProcesses: Number.MAX_SAFE_INTEGER }, context), true);
  assert.equal(context.metadata.get(HOST_DIAGNOSTICS), stored);
  assert.match(String(invokeCheck(processCountCheck, { maximumProcesses: 0 }, context)), /positive safe integer/);
  assert.equal(hostDiagnosticsWorkflow.steps.length, 2);

  await assert.rejects(getHostDiagnostics(async () => {
    throw Object.assign(new Error("private process arguments"), { code: 1, stderr: "secret process data" });
  }, "win32"), (error: Error) => {
    assert.match(error.message, /Host process diagnostic failed \(1\)/);
    assert.doesNotMatch(error.message, /secret process data|private process arguments/);
    return true;
  });
});
