import { z } from "zod";
import { DNS_PROBE, TCP_PROBE } from "../actions/network-diagnostics.js";
import { checkDnsResolution, checkTcpReachability } from "../../integrations/network-diagnostics.js";
import { checkMetadata } from "./contract.js";
import type { Check } from "../types.js";

const inputSchema = z.object({});
const dnsContextSchema = z.object({ [DNS_PROBE]: z.object({
  hostname: z.string(),
  addresses: z.array(z.string()),
  resolved: z.boolean(),
  durationMs: z.number(),
  errorCode: z.string().optional(),
}) });
const tcpContextSchema = z.object({ [TCP_PROBE]: z.object({
  host: z.string(),
  port: z.number(),
  reachable: z.boolean(),
  durationMs: z.number(),
  errorCode: z.string().optional(),
}) });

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
