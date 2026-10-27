import { z } from "zod";
import { DNS_PROBE, TCP_PROBE } from "../actions/network-diagnostics.js";
import { checkDnsResolution, checkTcpReachability } from "../../integrations/network-diagnostics.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({}).describe("No input options are required to evaluate a stored network probe.");
const dnsContextSchema = z.object({ [DNS_PROBE]: z.object({
  hostname: z.string().describe("Hostname queried by the DNS probe."),
  addresses: z.array(z.string().describe("Resolved IP address.")).describe("IP addresses returned by the resolver."),
  resolved: z.boolean().describe("Whether the hostname resolved successfully."),
  durationMs: z.number().describe("DNS probe duration in milliseconds."),
  errorCode: z.string().optional().describe("Resolver error code when the query failed."),
}).describe("DNS probe result recorded by the network-diagnostics action.") }).describe("Context containing the stored DNS probe result.");
const tcpContextSchema = z.object({ [TCP_PROBE]: z.object({
  host: z.string().describe("Hostname or address targeted by the TCP probe."),
  port: z.number().describe("TCP destination port."),
  reachable: z.boolean().describe("Whether a TCP connection was established."),
  durationMs: z.number().describe("TCP probe duration in milliseconds."),
  errorCode: z.string().optional().describe("Connection error code when the target was unreachable."),
}).describe("TCP probe result recorded by the network-diagnostics action.") }).describe("Context containing the stored TCP probe result.");

export const dnsResolvedCheck: Check<object, typeof inputSchema, typeof dnsContextSchema> = {
  id: "dns-resolved",
  inputSchema,
  contextSchema: dnsContextSchema,
  describe: () => checkMetadata("DNS resolution succeeded", "Checks the stored DNS probe result without changing state.", "Evaluates the stored DNS probe result."),
  evaluate: (_input, context) => checkDnsResolution(context[DNS_PROBE]),
};

export const tcpReachableCheck: Check<object, typeof inputSchema, typeof tcpContextSchema> = {
  id: "tcp-reachable",
  inputSchema,
  contextSchema: tcpContextSchema,
  describe: () => checkMetadata("TCP host is reachable", "Checks the stored TCP probe result without changing state.", "Evaluates the stored TCP probe result."),
  evaluate: (_input, context) => checkTcpReachability(context[TCP_PROBE]),
};
