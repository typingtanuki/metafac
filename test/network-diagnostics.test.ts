import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, type AddressInfo, type Socket } from "node:net";
import test from "node:test";
import { checkDnsResolution, checkTcpReachability, probeDns, probeTcp } from "../src/integrations/network-diagnostics.js";
import { DNS_PROBE, TCP_PROBE, probeDnsAction, probeTcpAction } from "../src/workflow/actions/network-diagnostics.js";
import { dnsResolvedCheck, tcpReachableCheck } from "../src/workflow/checks/network-diagnostics.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { networkDiagnosticsWorkflow } from "../examples/network-diagnostics-workflow.js";

function workflowContext(): WorkflowContext {
  return { id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

test("DNS probe validates and stores structured success, failure, and timeout results", async () => {
  const success = await probeDns("example.test", 1_000, async () => [
    { address: "192.0.2.12", family: 4 },
    { address: "2001:db8::1", family: 6 },
  ]);
  assert.deepEqual(success.addresses, ["192.0.2.12", "2001:db8::1"]);
  assert.equal(success.resolved, true);
  assert.equal(checkDnsResolution(success), true);
  assert.ok(success.durationMs >= 0);

  const failure = await probeDns("missing.test", 1_000, async () => { throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); });
  assert.equal(failure.resolved, false);
  assert.match(String(checkDnsResolution(failure)), /ENOTFOUND/);
  assert.equal(failure.errorCode, "ENOTFOUND");
  const timeout = await probeDns("slow.test", 100, () => new Promise(() => {}));
  assert.equal(timeout.errorCode, "ETIMEDOUT");
  await assert.rejects(probeDns("bad host", 1_000), /valid hostname/);

  const context = workflowContext();
  await probeDnsAction.execute({ context, hostname: "localhost", timeoutMs: 1_000 });
  assert.equal((context.metadata.get(DNS_PROBE) as { resolved: boolean }).resolved, true);
  const checkContext = { ...context, metadata: context.metadata };
  assert.equal(dnsResolvedCheck.check({ context: checkContext }), true);
  assert.equal(networkDiagnosticsWorkflow.steps.length, 4);
});

test("TCP probe establishes local reachability, reports failures, and bounds pending connections", async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const success = await probeTcp("127.0.0.1", port, 1_000);
    assert.equal(success.reachable, true);
    assert.equal(checkTcpReachability(success), true);
    const context = workflowContext();
    await probeTcpAction.execute({ context, host: "127.0.0.1", port, timeoutMs: 1_000 });
    assert.equal((context.metadata.get(TCP_PROBE) as { reachable: boolean }).reachable, true);
    assert.equal(tcpReachableCheck.check({ context: { ...context, metadata: context.metadata } }), true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  const closedPort = await probeTcp("127.0.0.1", port, 1_000);
  assert.equal(closedPort.reachable, false);
  assert.match(String(checkTcpReachability(closedPort)), /failed/);
  assert.ok(closedPort.errorCode);

  const fakeSocket = Object.assign(new EventEmitter(), { destroy() {} }) as unknown as Pick<Socket, "once" | "destroy">;
  const timedOut = await probeTcp("127.0.0.1", port, 100, () => fakeSocket);
  assert.equal(timedOut.reachable, false);
  assert.equal(timedOut.errorCode, "ETIMEDOUT");
  await assert.rejects(probeTcp("127.0.0.1", 0), /TCP port must be/);
});
