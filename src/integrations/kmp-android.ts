import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";
import { runTechnologyCommand, type TechnologyCommandRuntime } from "./technology-commands.js";

/** Copies an APK to each authorized ADB device and optionally installs it. */
export async function pushApkToDevices(repositoryPath: string, apkPath: string, install = false, runtime: TechnologyCommandRuntime = {}): Promise<string[]> {
  if (!repositoryPath?.trim()) throw new Error("Repository path is required");
  if (!apkPath?.trim() || apkPath.includes("\0")) throw new Error("APK path is required");
  const root = resolve(repositoryPath);
  const source = resolve(root, apkPath);
  const devices = await runTechnologyCommand("adb", ["devices"], root, runtime);
  if (devices.exitCode !== 0) throw new Error(`ADB device discovery failed (exit ${devices.exitCode})${processDiagnostics(devices)}${fullOutputReference(devices)}`);
  const output = devices.stdout ?? (devices.outputFile ? await readFile(devices.outputFile, "utf8") : devices.tail?.join("\n") ?? "");
  const serials = output.split(/\r?\n/u).flatMap((line) => {
    const match = /^(\S+)\s+device\s*$/u.exec(line.trim());
    return match ? [match[1]!] : [];
  });
  if (serials.length === 0) throw new Error("No authorized ADB devices connected");
  const destination = `/data/local/tmp/${basename(source)}`;
  for (const serial of serials) {
    const result = await runTechnologyCommand("adb", ["-s", serial, "push", source, destination], root, runtime);
    if (result.exitCode !== 0) throw new Error(`ADB push to ${serial} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`);
    if (install) {
      const installed = await runTechnologyCommand("adb", ["-s", serial, "install", "-r", source], root, runtime);
      if (installed.exitCode !== 0) throw new Error(`ADB install on ${serial} failed (exit ${installed.exitCode})${processDiagnostics(installed)}${fullOutputReference(installed)}`);
    }
  }
  return serials;
}
