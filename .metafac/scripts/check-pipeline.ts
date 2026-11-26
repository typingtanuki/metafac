import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export type CheckGateId = "typecheck" | "development" | "fixtures" | "build" | "package" | "docs";
export type CheckPipelineName = "fast" | "ci";
export type CheckGateResult = { exitCode: number; output?: string; error?: string };
export type CheckGateExecutor = (gate: (typeof CHECK_GATES)[CheckGateId]) => CheckGateResult | Promise<CheckGateResult>;

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

export const CHECK_GATES = {
  typecheck: { name: "TypeScript examples and source", file: pnpm, args: ["typecheck"] },
  development: { name: "Tests and lint", file: pnpm, args: ["--dir", ".metafac", "check"] },
  fixtures: { name: "Rust-native offline agent fixture and grader checks (no model request)", file: "cargo", args: ["test", "--locked", "--test", "agent_behavior"] },
  build: { name: "Build", file: pnpm, args: ["build"] },
  package: { name: "Package and API consumer", file: pnpm, args: ["check:package"] },
  docs: { name: "Documentation links and executable examples", file: pnpm, args: ["check:docs"] },
} as const;

export const CHECK_PIPELINES: Readonly<Record<CheckPipelineName, readonly CheckGateId[]>> = {
  fast: ["development", "fixtures"],
  ci: ["typecheck", "development", "fixtures", "build", "package", "docs"],
};

function executeGate(gate: (typeof CHECK_GATES)[CheckGateId]): CheckGateResult {
  const result = spawnSync(gate.file, gate.args, {
    cwd: resolve(fileURLToPath(new URL("../../", import.meta.url))),
    encoding: "utf8",
    timeout: 30 * 60 * 1000,
    maxBuffer: 32 * 1024 * 1024,
    shell: process.platform === "win32" && /\.cmd$/iu.test(gate.file),
    windowsHide: true,
  });
  return {
    exitCode: result.status ?? 1,
    output: [result.stdout, result.stderr].filter(Boolean).join("\n"),
    ...(result.error ? { error: result.error.message } : {}),
  };
}

export async function runCheckPipeline(
  name: CheckPipelineName,
  execute: CheckGateExecutor = executeGate,
  write: (line: string) => void = console.log,
): Promise<boolean> {
  const gates = CHECK_PIPELINES[name];
  if (!gates) throw new Error(`Unknown check pipeline: ${String(name)}`);

  for (const [index, gateId] of gates.entries()) {
    const gate = CHECK_GATES[gateId];
    const result = await execute(gate);
    if (result.exitCode === 0) {
      write(`PASS: ${gate.name}`);
      continue;
    }

    write(`FAIL: ${gate.name} (exit ${result.exitCode})`);
    if (result.error) write(result.error);
    const diagnostics = result.output?.trim().split(/\r?\n/u).slice(-30).join("\n");
    if (diagnostics) write(diagnostics);
    for (const skippedId of gates.slice(index + 1)) write(`NOT RUN: ${CHECK_GATES[skippedId].name}`);
    return false;
  }

  write(`Pipeline passed: ${name}`);
  return true;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
  const name = process.argv[2];
  if (name !== "fast" && name !== "ci") {
    console.error("Usage: pnpm check:fast | pnpm check:ci");
    process.exitCode = 2;
  } else if (!await runCheckPipeline(name)) {
    process.exitCode = 1;
  }
}
