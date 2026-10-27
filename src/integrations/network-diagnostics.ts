import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createConnection, type Socket } from "node:net";

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 30_000;

export type DnsResult = { hostname: string; addresses: string[]; resolved: boolean; durationMs: number; errorCode?: string };
export type TcpResult = { host: string; port: number; reachable: boolean; durationMs: number; errorCode?: string };
export type DnsResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
export type TcpConnector = (options: { host: string; port: number }) => Pick<Socket, "once" | "destroy">;

function validateHostname(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 253 || value.trim() !== value) throw new Error("A valid hostname or IP address is required");
  if (isIP(value)) return value;
  const hostname = value.endsWith(".") ? value.slice(0, -1) : value;
  const labels = hostname.split(".");
  if (!hostname || labels.some((label) => label.length < 1 || label.length > 63 || !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))) {
    throw new Error("A valid hostname or IP address is required");
  }
  return value;
}

function validateTimeout(timeoutMs: number | undefined): number {
  const value = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(value) || value < 100 || value > MAX_TIMEOUT_MS) throw new Error(`Network probe timeout must be between 100 and ${MAX_TIMEOUT_MS} milliseconds`);
  return value;
}

function errorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? (error as NodeJS.ErrnoException).code : undefined;
  return typeof code === "string" ? code : "NETWORK_ERROR";
}

const systemDnsResolver: DnsResolver = (hostname) => lookup(hostname, { all: true, verbatim: true });

export async function probeDns(hostnameInput: string, timeoutInput?: number, resolver: DnsResolver = systemDnsResolver): Promise<DnsResult> {
  const hostname = validateHostname(hostnameInput);
  const timeoutMs = validateTimeout(timeoutInput);
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const records = await Promise.race([
      resolver(hostname),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("DNS timeout"), { code: "ETIMEDOUT" })), timeoutMs); }),
    ]);
    const addresses = [...new Set(records.map(({ address, family }) => {
      const actualFamily = isIP(address);
      if (!actualFamily || actualFamily !== family) throw new Error("DNS resolver returned invalid address data");
      return address;
    }))];
    if (!addresses.length) return { hostname, addresses, resolved: false, durationMs: Date.now() - started, errorCode: "ENODATA" };
    return { hostname, addresses, resolved: true, durationMs: Date.now() - started };
  } catch (error) {
    return { hostname, addresses: [], resolved: false, durationMs: Date.now() - started, errorCode: errorCode(error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function probeTcp(hostInput: string, portInput: number, timeoutInput?: number, connector: TcpConnector = createConnection): Promise<TcpResult> {
  const host = validateHostname(hostInput);
  if (!Number.isInteger(portInput) || portInput < 1 || portInput > 65_535) throw new Error("TCP port must be between 1 and 65535");
  const timeoutMs = validateTimeout(timeoutInput);
  const started = Date.now();
  return new Promise((resolve) => {
    const socket = connector({ host, port: portInput });
    let settled = false;
    const finish = (reachable: boolean, code?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ host, port: portInput, reachable, durationMs: Date.now() - started, ...(code ? { errorCode: code } : {}) });
    };
    const timer = setTimeout(() => finish(false, "ETIMEDOUT"), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", (error) => finish(false, errorCode(error)));
  });
}

function hasDnsResult(value: unknown): value is DnsResult {
  if (!value || typeof value !== "object") return false;
  const result = value as DnsResult;
  return typeof result.hostname === "string" && typeof result.resolved === "boolean" && Array.isArray(result.addresses) &&
    result.addresses.every((address) => typeof address === "string" && isIP(address) > 0);
}

export function checkDnsResolution(result: unknown): true | string {
  if (!hasDnsResult(result)) return "DNS probe has not been run or returned invalid data.";
  return result.resolved ? true : `DNS resolution failed (${result.errorCode ?? "unknown error"}).`;
}

function hasTcpResult(value: unknown): value is TcpResult {
  if (!value || typeof value !== "object") return false;
  const result = value as TcpResult;
  return typeof result.host === "string" && Number.isInteger(result.port) && result.port >= 1 && result.port <= 65_535 &&
    typeof result.reachable === "boolean" && Number.isFinite(result.durationMs) && result.durationMs >= 0;
}

export function checkTcpReachability(result: unknown): true | string {
  if (!hasTcpResult(result)) return "TCP probe has not been run or returned invalid data.";
  return result.reachable ? true : `TCP connection failed (${result.errorCode ?? "unknown error"}).`;
}
