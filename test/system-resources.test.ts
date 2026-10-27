import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkMinimumAvailableDiskSpace, getDiskUsage, getSystemResources } from "../src/integrations/system-resources.js";
import { DISK_USAGE, SYSTEM_RESOURCES, collectDiskUsageAction, collectSystemResourcesAction } from "../src/workflow/actions/system-resources.js";
import { minimumAvailableDiskCheck } from "../src/workflow/checks/system-resources.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { runWorkflow } from "../src/workflow/runner.js";
import { systemResourcesWorkflow } from "../examples/system-resources-workflow.js";
import { invokeAction, invokeCheck } from "./workflow-contract-helpers.js";
function workflowContext(): WorkflowContext {
  return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("system resource snapshot contains validated host values and is stored by its action", async () => {
  const snapshot = getSystemResources();
  assert.ok(snapshot.hostname.length > 0);
  assert.ok(snapshot.cpuCount > 0);
  assert.ok(snapshot.totalMemoryBytes > 0);
  assert.ok(snapshot.freeMemoryBytes >= 0 && snapshot.freeMemoryBytes <= snapshot.totalMemoryBytes);
  if (process.platform === "win32") assert.equal(snapshot.loadAverage, null);
  else assert.ok(snapshot.loadAverage?.every(Number.isFinite));

  const context = workflowContext();
  await invokeAction(collectSystemResourcesAction, {}, context);
  const collected = context.metadata.get(SYSTEM_RESOURCES) as typeof snapshot | undefined;
  assert.ok(collected);
  assert.equal(collected.cpuCount, snapshot.cpuCount);
  assert.ok(collected.totalMemoryBytes > 0);
  assert.equal(systemResourcesWorkflow.steps.length, 3);
});

test("disk usage returns structured filesystem data and the check reads metadata only", async () => {
  const path = await mkdtemp(join(tmpdir(), "factory-disk-"));
  try {
    const usage = await getDiskUsage(path);
    assert.equal(usage.path, resolve(path));
    assert.ok(usage.totalBytes > 0);
    assert.ok(usage.usedBytes >= 0);
    assert.ok(usage.availableBytes >= 0);
    assert.ok(usage.usedBytes + usage.availableBytes <= usage.totalBytes);
    assert.ok(usage.capacityPercent >= 0 && usage.capacityPercent <= 100);
    assert.equal(checkMinimumAvailableDiskSpace(usage, 0), true);
    assert.match(String(checkMinimumAvailableDiskSpace(usage, Number.MAX_SAFE_INTEGER)), /Only .* bytes are available/);
    assert.match(String(checkMinimumAvailableDiskSpace(undefined, 1)), /not been collected/);
    assert.match(String(checkMinimumAvailableDiskSpace(usage, -1)), /non-negative safe integer/);
    await assert.rejects(getDiskUsage("  "), /Disk path is required/);
    await assert.rejects(getDiskUsage(join(path, "missing")));

    const context = workflowContext();
    await invokeAction(collectDiskUsageAction, { diskPath: path }, context);
    assert.equal((context.metadata.get(DISK_USAGE) as typeof usage).path, usage.path);
    const storedUsage = context.metadata.get(DISK_USAGE);
    assert.equal(invokeCheck(minimumAvailableDiskCheck, { minimumAvailableBytes: 0 }, context), true);
    assert.match(String(invokeCheck(minimumAvailableDiskCheck, { minimumAvailableBytes: Number.MAX_SAFE_INTEGER }, context)), /Only .* bytes are available/);
    assert.equal(context.metadata.get(DISK_USAGE), storedUsage);

    const previousRunsDirectory = process.env.SOFTWARE_FACTORY_RUNS_DIR;
    process.env.SOFTWARE_FACTORY_RUNS_DIR = join(path, "workflow-history");
    try {
      const run = await runWorkflow(systemResourcesWorkflow, { diskPath: path, minimumAvailableBytes: 0 });
      assert.equal(run.status, "succeeded");
      assert.ok(run.metadata.has(SYSTEM_RESOURCES));
    } finally {
      if (previousRunsDirectory === undefined) delete process.env.SOFTWARE_FACTORY_RUNS_DIR;
      else process.env.SOFTWARE_FACTORY_RUNS_DIR = previousRunsDirectory;
    }
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
