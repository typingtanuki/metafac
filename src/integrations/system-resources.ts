import { statfs } from "node:fs/promises";
import { cpus, freemem, hostname, loadavg, platform, totalmem, uptime, arch } from "node:os";
import { resolve } from "node:path";


export type SystemResources = {
  hostname: string;
  platform: string;
  architecture: string;
  cpuCount: number;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  uptimeSeconds: number;
  loadAverage: number[] | null;
};

export type DiskUsage = {
  path: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  capacityPercent: number;
};


export function getSystemResources(): SystemResources {
  return {
    hostname: hostname(),
    platform: platform(),
    architecture: arch(),
    cpuCount: cpus().length,
    totalMemoryBytes: totalmem(),
    freeMemoryBytes: freemem(),
    uptimeSeconds: uptime(),
    loadAverage: process.platform === "win32" ? null : loadavg(),
  };
}

function safeBytes(value: bigint, name: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`Disk ${name} is outside the supported byte range`);
  return Number(value);
}

export async function getDiskUsage(path: string): Promise<DiskUsage> {
  if (typeof path !== "string" || !path.trim()) throw new Error("Disk path is required");
  const absolutePath = resolve(path);
  const filesystem = await statfs(absolutePath, { bigint: true });
  const totalBytes = safeBytes(filesystem.blocks * filesystem.bsize, "total");
  const usedBytes = safeBytes((filesystem.blocks - filesystem.bfree) * filesystem.bsize, "used");
  const availableBytes = safeBytes(filesystem.bavail * filesystem.bsize, "available");
  if (usedBytes > totalBytes) throw new Error("Disk filesystem returned inconsistent usage values");
  return {
    path: absolutePath,
    totalBytes,
    usedBytes,
    availableBytes,
    capacityPercent: totalBytes ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0,
  };
}

function isDiskUsage(value: unknown): value is DiskUsage {
  if (!value || typeof value !== "object") return false;
  const usage = value as DiskUsage;
  return typeof usage.path === "string" && Boolean(usage.path) &&
    Number.isSafeInteger(usage.totalBytes) && usage.totalBytes >= 0 &&
    Number.isSafeInteger(usage.usedBytes) && usage.usedBytes >= 0 && usage.usedBytes <= usage.totalBytes &&
    Number.isSafeInteger(usage.availableBytes) && usage.availableBytes >= 0 &&
    Number.isFinite(usage.capacityPercent) && usage.capacityPercent >= 0 && usage.capacityPercent <= 100;
}

export function checkMinimumAvailableDiskSpace(usage: unknown, minimumAvailableBytes: number): true | string {
  if (!Number.isSafeInteger(minimumAvailableBytes) || minimumAvailableBytes < 0) return "Minimum available bytes must be a non-negative safe integer.";
  if (!isDiskUsage(usage)) return "Disk usage has not been collected or is invalid.";
  return usage.availableBytes >= minimumAvailableBytes
    ? true
    : `Only ${usage.availableBytes} bytes are available; ${minimumAvailableBytes} are required.`;
}
