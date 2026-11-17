import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  deployKubernetesImage,
  inspectKubernetesDeployment,
  type KubernetesDeploymentAuthorizationRequest,
  type KubernetesDeploymentCommandResult,
  type KubernetesDeploymentRuntime,
  type KubernetesDeploymentTarget,
} from "../src/integrations/kubernetes-deployment.js";

const target: KubernetesDeploymentTarget = {
  context: "staging",
  namespace: "mobile",
  deployment: "client-api",
  container: "app",
};
const previousImage = `registry.example.test/mobile/app@sha256:${"a".repeat(64)}`;
const candidateImage = `registry.example.test/mobile/app@sha256:${"b".repeat(64)}`;

function deployment(image: string, generation = 1, ready = true) {
  return {
    metadata: { name: target.deployment, namespace: target.namespace, resourceVersion: String(generation * 10), generation },
    spec: {
      replicas: 1,
      template: {
        spec: {
          containers: [{
            name: target.container,
            image,
            env: [{ name: "DATABASE_PASSWORD", value: "must-not-leak" }],
          }],
        },
      },
    },
    status: {
      observedGeneration: ready ? generation : generation - 1,
      updatedReplicas: ready ? 1 : 0,
      readyReplicas: ready ? 1 : 0,
      availableReplicas: ready ? 1 : 0,
    },
  };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "metafac-kubernetes-deployment-"));
  const kubeconfigPath = join(directory, "config");
  await writeFile(kubeconfigPath, "apiVersion: v1\nkind: Config\n");
  return {
    directory,
    options: {
      kubeconfigPath,
      target,
      image: candidateImage,
      timeoutMs: 30_000,
    },
  };
}

function fakeRuntime(
  states: unknown[],
  patchResult: KubernetesDeploymentCommandResult = { exitCode: 0, stdout: "deployment.apps/client-api patched" },
) {
  const calls: { args: readonly string[]; timeoutMs: number }[] = [];
  const runtime: KubernetesDeploymentRuntime = {
    async run(args, timeoutMs) {
      calls.push({ args, timeoutMs });
      if (args.includes("get")) {
        const state = states.shift();
        if (!state) throw new Error("No fake deployment state remains");
        return { exitCode: 0, stdout: JSON.stringify(state) };
      }
      if (args.includes("patch")) return patchResult;
      if (args.includes("rollout")) return { exitCode: 0, stdout: "deployment successfully rolled out" };
      throw new Error("Unexpected kubectl command");
    },
  };
  return { runtime, calls };
}

function approve(request: KubernetesDeploymentAuthorizationRequest) {
  return {
    decision: "approved" as const,
    candidateSha256: request.candidateSha256,
    approvalId: "approval-17",
    approvedBy: "release-manager",
    approvedAt: "2026-01-02T03:04:05.000Z",
  };
}

test("Kubernetes deployment authorizes an exact image and verifies it after the write", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime, calls } = fakeRuntime([
      deployment(previousImage),
      deployment(previousImage),
      deployment(candidateImage, 2),
    ]);
    let authorization: KubernetesDeploymentAuthorizationRequest | undefined;
    const result = await deployKubernetesImage(options, async (request) => {
      authorization = request;
      return approve(request);
    }, runtime);

    assert.equal(result.outcome, "deployed");
    assert.equal(result.state?.image, candidateImage);
    assert.equal(result.state?.ready, true);
    assert.equal(result.approvalId, "approval-17");
    assert.equal(authorization?.target.deployment, target.deployment);
    assert.equal(authorization?.image, candidateImage);
    assert.equal(authorization?.artifactDigest, "b".repeat(64));
    assert.equal(authorization?.currentImage, previousImage);
    assert.equal(authorization?.candidateSha256.length, 64);

    const patchCall = calls.find(({ args }) => args.includes("patch"));
    assert.ok(patchCall);
    const patchArgument = patchCall.args.find((argument) => argument.startsWith("--patch="));
    assert.ok(patchArgument);
    const patch = JSON.parse(patchArgument.slice("--patch=".length));
    assert.equal(patch.metadata.resourceVersion, "10");
    assert.deepEqual(patch.spec.template.spec.containers, [{ name: target.container, image: candidateImage }]);
    assert.deepEqual(calls.filter(({ args }) => args.includes("get")).length, 3);
    assert.equal(calls.some(({ args }) => args.includes("rollout")), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Kubernetes deployment denial performs no write", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime, calls } = fakeRuntime([deployment(previousImage)]);
    const result = await deployKubernetesImage(options, async () => ({ decision: "denied" }), runtime);
    assert.equal(result.outcome, "denied");
    assert.equal(calls.some(({ args }) => args.includes("patch")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Kubernetes deployment refuses to write after target generation changes during approval", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime, calls } = fakeRuntime([
      deployment(previousImage, 1),
      deployment(previousImage, 2),
    ]);
    const result = await deployKubernetesImage(options, async (request) => approve(request), runtime);
    assert.equal(result.outcome, "failed");
    assert.match(result.summary, /changed after authorization/u);
    assert.equal(calls.some(({ args }) => args.includes("patch")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("timed-out Kubernetes writes remain unknown when readback still sees the prior image", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime } = fakeRuntime(
      [deployment(previousImage), deployment(previousImage), deployment(previousImage)],
      { exitCode: null, timedOut: true },
    );
    const result = await deployKubernetesImage(options, async (request) => approve(request), runtime);
    assert.equal(result.outcome, "unknown");
    assert.match(result.summary, /inspect before retrying/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("read-after-write confirms deployment even when kubectl reports a timeout", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime } = fakeRuntime(
      [deployment(previousImage), deployment(previousImage), deployment(candidateImage, 2)],
      { exitCode: null, timedOut: true },
    );
    const result = await deployKubernetesImage(options, async (request) => approve(request), runtime);
    assert.equal(result.outcome, "deployed");
    assert.equal(result.state?.image, candidateImage);
    assert.equal(result.state?.ready, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an already-current ready deployment skips authorization and mutation", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime, calls } = fakeRuntime([deployment(candidateImage)]);
    const result = await deployKubernetesImage(options, async () => {
      throw new Error("authorizer must not run");
    }, runtime);
    assert.equal(result.outcome, "already-current");
    assert.equal(calls.some(({ args }) => args.includes("patch")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Kubernetes inspection returns selected deployment state without template secrets", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime } = fakeRuntime([deployment(previousImage)]);
    const state = await inspectKubernetesDeployment(options, runtime);
    assert.equal(state.image, previousImage);
    assert.equal(JSON.stringify(state).includes("must-not-leak"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Kubernetes deployment rejects mutable image tags before invoking kubectl", async () => {
  const { directory, options } = await fixture();
  try {
    const { runtime, calls } = fakeRuntime([]);
    await assert.rejects(
      deployKubernetesImage({ ...options, image: "registry.example.test/mobile/app:latest" }, async (request) => approve(request), runtime),
      /pinned to a lowercase SHA-256 digest/u,
    );
    assert.equal(calls.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
