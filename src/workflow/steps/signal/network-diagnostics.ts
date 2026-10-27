import type { Step } from "../../types.js";
import { probeDnsAction, type DnsOptions, type TcpOptions, probeTcpAction } from "../../actions/network-diagnostics.js";

export const probeDnsStep: Step<DnsOptions> = {
  name: "Probe DNS",
  description: "Resolve a hostname within a bounded timeout.",
  action: probeDnsAction,
};

export const probeTcpStep: Step<TcpOptions> = {
  name: "Probe TCP reachability",
  description: "Probe a host and port over TCP within a bounded timeout.",
  action: probeTcpAction,
};
