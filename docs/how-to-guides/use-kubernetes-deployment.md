# Deploy a digest-pinned image to Kubernetes

`metafac/integrations/kubernetes-deployment` exports `deployKubernetesImage` and `inspectKubernetesDeployment`. The deployment operation targets one explicit kubeconfig, context, namespace, Deployment, and container. It accepts only a lowercase SHA-256-pinned image, requires a host-owned approval bound to the exact image and observed prior state, and confirms the write with a fresh Deployment read.

```ts
import {
  deployKubernetesImage,
  inspectKubernetesDeployment,
} from "metafac/integrations/kubernetes-deployment";

const deploymentOptions = {
  kubeconfigPath: "/run/secrets/staging.kubeconfig",
  target: {
    context: "staging",
    namespace: "mobile",
    deployment: "client-api",
    container: "app",
  },
  image: "registry.example.com/mobile/client-api@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

const result = await deployKubernetesImage(
  deploymentOptions,
  async (request) => {
    // This trusted host callback must authorize the exact target and candidate digest.
    const approval = await releasePolicy.authorizeDeployment({
      target: request.target,
      image: request.image,
      candidateSha256: request.candidateSha256,
      currentImage: request.currentImage,
      currentGeneration: request.currentGeneration,
    });
    return approval
      ? {
          decision: "approved",
          candidateSha256: request.candidateSha256,
          approvalId: approval.id,
          approvedBy: approval.actor,
          approvedAt: approval.timestamp,
        }
      : { decision: "denied" };
  },
);

if (result.outcome !== "deployed" && result.outcome !== "already-current") {
  throw new Error(result.summary);
}

// Use this read-only operation to inspect state before any explicitly authorized recovery.
const current = await inspectKubernetesDeployment(deploymentOptions);
```

`kubeconfigPath` must be an absolute path to a readable regular file. `kubectl` runs without a shell and receives explicit `--kubeconfig`, `--context`, and `--namespace` arguments. The default deployment timeout is five minutes; callers may select 1,000–300,000 ms. During deployment, each Kubernetes inspection is bounded to five seconds and the authorization callback to 30 seconds. Standalone inspection uses its selected timeout. Install `kubectl` and provision the selected context before calling the API.

The authorizer is trusted host code, not a sandbox. It receives the target, candidate image/digest, and observed prior image/generation. Its approval must echo the request's `candidateSha256` and include an approval ID, actor, and valid timestamp. Denial and invalid/late approvals do not write. After approval, the operation reads state again and refuses to patch if the image or generation changed. The patch updates only the selected container and includes the observed resource version as an optimistic-concurrency precondition.

A successful patch is followed by a bounded rollout-status check and a fresh Deployment read. The result is `deployed` only when that read shows the requested image and all desired replicas ready. If the patch times out or its outcome is otherwise ambiguous, read-after-write still runs; a state that does not confirm readiness is `unknown`, not a retry instruction. Call `inspectKubernetesDeployment` before a separately authorized recovery. The library never retries, rolls back, changes another container, or returns raw Deployment JSON. Results include selected image, resource version, generation, and replica readiness counts, but omit pod-template environment variables and other unselected fields.

A Deployment may have zero replicas; this API does not classify zero-replica state as ready. The API only deploys an existing Kubernetes Deployment; it does not create clusters, apply manifests, build/push images, configure registry credentials, or provide a workflow-step adapter.
