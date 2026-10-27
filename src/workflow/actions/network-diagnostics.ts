import type { Action } from "../types.js";
import { probeDns, probeTcp } from "../../integrations/network-diagnostics.js";
export const DNS_PROBE = "dnsProbe";
export const TCP_PROBE = "tcpProbe";

export type DnsOptions = { hostname: string; timeoutMs?: number };
export type TcpOptions = { host: string; port: number; timeoutMs?: number };

export const probeDnsAction: Action<DnsOptions> = {
  name: "Probe DNS",
  description: "Resolves a validated hostname with a bounded timeout and stores the structured result.",
  async execute({ context, hostname, timeoutMs }) {
    context.metadata.set(DNS_PROBE, await probeDns(hostname!, timeoutMs));
  },
};

export const probeTcpAction: Action<TcpOptions> = {
  name: "Probe TCP reachability",
  description: "Checks whether a TCP connection can be established to a validated host and port within the timeout.",
  async execute({ context, host, port, timeoutMs }) {
    context.metadata.set(TCP_PROBE, await probeTcp(host!, port!, timeoutMs));
  },
};
