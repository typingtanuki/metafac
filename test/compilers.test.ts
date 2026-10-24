import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectCompiler, runCompiler } from "../src/integrations/compilers.js";

async function project() { return mkdtemp(join(tmpdir(), "factory-compiler-")); }

test("compiler detection prefers Gradle configuration, then TypeScript config and Java sources", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}");
    assert.equal(await detectCompiler(root), "tsc");
    await writeFile(join(root, "build.gradle.kts"), "plugins { id(\"java\") }");
    assert.equal(await detectCompiler(root), "gradle");
    await rm(join(root, "build.gradle.kts")); await rm(join(root, "tsconfig.json"));
    await writeFile(join(root, "Hello World.java"), "class HelloWorld {}");
    assert.equal(await detectCompiler(root), "javac");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("TypeScript compiler uses no-emit mode and normalizes failure status", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "tsconfig.json"), "{}");
    const result = await runCompiler({ projectPath: root }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "tsc"); assert.deepEqual(args, ["--noEmit", "--project", join(root, "tsconfig.json")]);
      assert.equal(cwd, root); assert.equal(timeout, 60_000); return { exitCode: 2 };
    } });
    assert.deepEqual(result, { compiler: "tsc", passed: false, exitCode: 2, summary: "tsc build failed (exit 2)" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("javac compiles discovered sources into a temporary output directory", async () => {
  const root = await project();
  try {
    await mkdir(join(root, "src")); await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "src", "Hello World.java"), "class HelloWorld {}");
    await writeFile(join(root, "node_modules", "Ignored.java"), "");
    const result = await runCompiler({ projectPath: root, compiler: "javac" }, { run: async (file, args) => {
      assert.equal(file, "javac"); assert.equal(args[0], "-d"); assert.ok(args.some((arg) => arg.endsWith("Hello World.java")));
      await access(args[1]!); return { exitCode: 0 };
    } });
    assert.equal(result.passed, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Gradle compiler invokes the wrapper main class and validates timeout", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "build.gradle"), ""); await mkdir(join(root, "gradle", "wrapper"), { recursive: true });
    await writeFile(join(root, "gradle", "wrapper", "gradle-wrapper.jar"), "fake");
    await runCompiler({ projectPath: root, timeoutMs: 5000 }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "java"); assert.deepEqual(args.slice(2), ["org.gradle.wrapper.GradleWrapperMain", "build"]);
      assert.equal(cwd, root); assert.equal(timeout, 5000); return { exitCode: 0 };
    } });
    await assert.rejects(runCompiler({ projectPath: root, compiler: "gradle", timeoutMs: 10 }), /timeout/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
