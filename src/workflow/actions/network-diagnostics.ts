import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { probeDns, probeTcp } from "../../integrations/network-diagnostics.js";
export const DNS_PROBE = "dnsProbe";
export const TCP_PROBE = "tcpProbe";

export type DnsOptions = { hostname: string; timeoutMs?: number };
export type TcpOptions = { host: string; port: number; timeoutMs?: number };

const dnsInputSchema = z.object({ hostname: z.string(), timeoutMs: z.number().optional() });
const emptyContextSchema = z.object({});

export const probeDnsAction: Action<DnsOptions, typeof dnsInputSchema, typeof emptyContextSchema> = {
  id: "probe-dns",
  inputSchema: dnsInputSchema,
  contextSchema: emptyContextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Probe DNS", summary: "Resolves a hostname.", description: "Resolves a validated hostname with a bounded timeout and stores the structured result.", resultSchema: { type: "null" }, effects: ["network-read"], credentials: [], requiredTools: [] };
  },
  async run({ hostname, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Probe DNS requires workflow runtime context");
    runtime.workflowContext.metadata.set(DNS_PROBE, await probeDns(hostname, timeoutMs));
    return null;
  },
};

const tcpInputSchema = z.object({ host: z.string(), port: z.number().int(), timeoutMs: z.number().optional() });

export const probeTcpAction: Action<TcpOptions, typeof tcpInputSchema, typeof emptyContextSchema> = {
  id: "probe-tcp",
  inputSchema: tcpInputSchema,
  contextSchema: emptyContextSchema,
  describe(): PluginEntryMetadata {
    return { title: "Probe TCP reachability", summary: "Checks TCP reachability.", description: "Checks whether a TCP connection can be established to a validated host and port within the timeout.", resultSchema: { type: "null" }, effects: ["network-read"], credentials: [], requiredTools: [] };
  },
  async run({ host, port, timeoutMs }, _context, runtime) {
    if (!runtime) throw new Error("Probe TCP reachability requires workflow runtime context");
    runtime.workflowContext.metadata.set(TCP_PROBE, await probeTcp(host, port, timeoutMs));
    return null;
  },
};
