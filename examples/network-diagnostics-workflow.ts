import type { Workflow } from "../src/workflow/types.js";
import { probeDnsAction, probeTcpAction, type DnsOptions, type TcpOptions } from "../src/workflow/actions/network-diagnostics.js";
import { dnsResolvedCheck, tcpReachableCheck } from "../src/workflow/checks/network-diagnostics.js";

type Options = DnsOptions & TcpOptions;

export const networkDiagnosticsWorkflow: Workflow<Options> = {
  name: "Check DNS and TCP reachability",
  description: "Runs bounded DNS and TCP diagnostics against a declared host.",
  startStep: "Probe DNS",
  steps: [
    {
      name: "Probe DNS",
      description: "Resolve the requested hostname and store its result.",
      action: probeDnsAction,
      next: "Require DNS success",
    },
    {
      name: "Require DNS success",
      description: "Stop if the host could not be resolved.",
      preExecutionGate: dnsResolvedCheck,
      next: "Probe TCP",
    },
    {
      name: "Probe TCP",
      description: "Attempt a bounded TCP handshake to the requested port.",
      action: probeTcpAction,
      next: "Require TCP reachability",
    },
    {
      name: "Require TCP reachability",
      description: "Stop if the TCP endpoint could not be reached.",
      preExecutionGate: tcpReachableCheck,
    },
  ],
};
