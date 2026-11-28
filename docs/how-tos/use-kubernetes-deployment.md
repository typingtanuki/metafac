---

id: "use-kubernetes-deployment"
title: "Deploy a digest-pinned image to Kubernetes"
revision: 2
trailingNewlines: 1
description: "How-to for Deploy a digest-pinned image to Kubernetes; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Deploy a digest-pinned image to Kubernetes

`metafac::kubernetes_deployment` exposes `deploy_kubernetes_image` and `inspect_kubernetes_deployment`. Deployment targets one explicit kubeconfig, context, namespace, Deployment, and container. It accepts only a lowercase SHA-256-pinned image, requires host-owned approval bound to the exact image and observed prior state, and confirms the write with a fresh Deployment read.

`kubeconfig_path` must identify a readable file. The operation invokes `kubectl` with explicit kubeconfig, context, and namespace arguments. Install `kubectl` and provision the selected context before calling it. Deployment and inspection have bounded timeouts.

The authorizer is trusted host code, not a sandbox. It receives the target, candidate image/digest, and observed prior image/generation. Its approval must echo the requested digest and include an approval ID, actor, and valid timestamp. After approval, the operation rereads state and refuses to patch if the image or generation changed. The patch updates only the selected container and uses resource-version optimistic concurrency.

A successful patch is followed by rollout-status checking and a fresh Deployment read. If the write outcome is ambiguous, the result is `unknown`, not a retry instruction; inspect state before a separately authorized recovery. The library never retries, rolls back, changes another container, or returns raw Deployment JSON. Zero replicas are not classified as ready.

This API deploys an existing Deployment only; it does not create clusters, apply manifests, build or push images, configure registry credentials, or provide a workflow-step adapter. Call it from caller-owned workflow code and apply policy there.
