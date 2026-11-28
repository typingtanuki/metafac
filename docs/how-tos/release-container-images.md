---

id: "release-container-images"
title: "Release a container image through a host"
revision: 2
trailingNewlines: 1
description: "How-to for Release a container image through a host; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Release a container image through a host

`releaseContainerImage(plan, runtime)` orchestrates host-owned build, scan, sign, authorization, and push callbacks. The plan pins source revision, destination, and build definition. The build result must report the same source revision plus immutable image and SBOM digests. Scanner and signer results must bind the exact image digest; authorization receives the destination and image/SBOM digests. Only then does the push callback run.

A mismatched build, scan, or signature blocks publication. Denial does not push. A push error or mismatched remote digest returns `unknown`, because the registry may already contain the image; no automatic retry occurs. The package does not implement a container engine, scanner, signer, registry credentials, or remote digest inspection. Those host callbacks are trusted and must return evidence from real operations.
