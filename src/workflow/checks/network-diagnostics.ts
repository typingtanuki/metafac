import type { Check } from "../types.js";
import { DNS_PROBE, TCP_PROBE } from "../actions/network-diagnostics.js";
import { checkDnsResolution, checkTcpReachability } from "../../integrations/network-diagnostics.js";

export const dnsResolvedCheck: Check<object> = {
  name: "DNS resolution succeeded",
  description: "Checks the stored DNS probe result without changing state.",
  check({ context }) {
    return checkDnsResolution(context.metadata.get(DNS_PROBE));
  },
};

export const tcpReachableCheck: Check<object> = {
  name: "TCP host is reachable",
  description: "Checks the stored TCP probe result without changing state.",
  check({ context }) {
    return checkTcpReachability(context.metadata.get(TCP_PROBE));
  },
};
