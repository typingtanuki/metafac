import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyReproducibleBuild } from "../src/integrations/reproducible-builds.js";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "metafac-repro-build-"));
  await Promise.all([mkdir(join(root, "one")), mkdir(join(root, "two"))]);
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("reproducible build verification requires pinned source and isolated workspaces", async () => {
  const { root, cleanup } = await fixture();
  try {
    const revision = "a".repeat(40);
    const outputs = [join(root, "one", "app.jar"), join(root, "two", "app.jar")];
    await Promise.all(outputs.map((path) => writeFile(path, "same artifact")));
    const result = await verifyReproducibleBuild(revision, ["timestamps"], {
      async build(attempt) {
        return {
          sourceRevision: revision,
          workspacePath: join(root, attempt === 1 ? "one" : "two"),
          artifactPath: outputs[attempt - 1],
          toolchain: { java: "21.0.1", gradle: "8.10" },
        };
      },
    });
    assert.equal(result.reproducible, true);
    assert.equal(result.artifacts[0]!.sha256, result.artifacts[1]!.sha256);
    assert.deepEqual(result.knownNondeterminism, ["timestamps"]);
    await assert.rejects(
      verifyReproducibleBuild(revision, [], {
        async build(attempt) {
          return {
            sourceRevision: revision,
            workspacePath: join(root, "one"),
            artifactPath: outputs[attempt - 1],
            toolchain: { java: "21" },
          };
        },
      }),
      /distinct isolated workspaces/u,
    );
    await assert.rejects(
      verifyReproducibleBuild(revision, [], {
        async build(attempt) {
          return {
            sourceRevision: "b".repeat(40),
            workspacePath: join(root, attempt === 1 ? "one" : "two"),
            artifactPath: outputs[attempt - 1],
            toolchain: { java: "21" },
          };
        },
      }),
      /different pinned source revision/u,
    );
  } finally {
    await cleanup();
  }
});

test("artifact mismatch or toolchain mismatch never reports reproducibility", async () => {
  const { root, cleanup } = await fixture();
  try {
    const revision = "c".repeat(40);
    const paths = [join(root, "one", "a"), join(root, "two", "b")];
    await Promise.all([writeFile(paths[0]!, "first"), writeFile(paths[1]!, "second")]);
    const result = await verifyReproducibleBuild(revision, [], {
      async build(attempt) {
        return {
          sourceRevision: revision,
          workspacePath: join(root, attempt === 1 ? "one" : "two"),
          artifactPath: paths[attempt - 1],
          toolchain: { rustc: attempt === 1 ? "1.80" : "1.81" },
        };
      },
    });
    assert.equal(result.reproducible, false);
    assert.notEqual(result.artifacts[0]!.sha256, result.artifacts[1]!.sha256);
  } finally {
    await cleanup();
  }
});
