import assert from "node:assert/strict";
import { test } from "node:test";
import { runNodePackageScript, type NodePackageManager } from "../src/integrations/node-package-manager.js";

import { createNodePackageManagerSteps } from "../src/workflow/steps/code/node-package-manager.js";

const managers: readonly NodePackageManager[] = ["npm", "pnpm", "yarn", "bun"];

for (const packageManager of managers) {
  test(`${packageManager} package scripts are selected explicitly`, async () => {
    const calls: { file: string; args: readonly string[]; cwd: string; tailLines?: number }[] = [];
    for (const script of ["test", "build", "lint"] as const) {
      await runNodePackageScript(packageManager, script, { projectPath: ".", tailLines: 7 }, {
        run: async (options) => {
          calls.push(options);
          return { exitCode: 0, outputFile: "output.log", lineCount: 0, tail: [] };
        },
      });
    }

    const executable = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : packageManager;
    const expectedCalls = (["test", "build", "lint"] as const).map((script) => ({
      file: executable,
      args: process.platform === "win32"
        ? ["/d", "/s", "/c", `"${packageManager === "bun" ? "bun" : `${packageManager}.cmd`} run ${script}"`]
        : ["run", script],
      cwd: process.cwd(),
      tailLines: 7,
    }));
    assert.deepEqual(calls, expectedCalls);
  });
}

test("package manager steps expose test, build, and lint and fail on nonzero exit", async () => {
  const steps = createNodePackageManagerSteps("pnpm", {
    run: async () => ({ exitCode: 12, outputFile: "/tmp/pnpm.log", lineCount: 18, tail: ["lint failed"] }),
  });
  assert.deepEqual(steps.map(({ name }) => name), ["Run tests with pnpm", "Run build with pnpm", "Run lint with pnpm"]);
  assert.deepEqual(steps.map(({ action }) => action?.id), ["run-pnpm-test", "run-pnpm-build", "run-pnpm-lint"]);
  assert.equal(steps[0]?.action?.inputSchema.safeParse({ projectPath: "/repo", tailLines: 30 }).success, true);
  assert.equal(steps[0]?.action?.inputSchema.safeParse({ projectPath: "/repo", tailLines: -1 }).success, false);
  await assert.rejects(
    Promise.resolve(steps[2]!.action!.run({ projectPath: "/repo" }, {})),
    /pnpm lint failed \(exit code 12\).*pnpm\.log \(18 lines\)/,
  );
});

test("package manager operation rejects unsupported manager and empty project path", async () => {
  await assert.rejects(runNodePackageScript("deno" as NodePackageManager, "test", { projectPath: "/repo" }), /Unsupported Node package manager/);
  await assert.rejects(runNodePackageScript("npm", "test", { projectPath: " " }), /Project path is required/);
});
