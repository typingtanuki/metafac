---

id: "use-platform-signing"
title: "Sign platform artifacts through a host"
revision: 2
trailingNewlines: 1
description: "How-to for Sign platform artifacts through a host; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Sign platform artifacts through a host

The Rust module `metafac::platform_signing` provides host-authorized signing plans for repository-contained artifacts. Call `plan_platform_signing` with a `PlatformSigner` (`Apple`, `Windows`, `Jvm`, or `Android`), repository path, artifact path, and destination URL to bind the plan to the artifact SHA-256 before signing.

Implement `PlatformSigningRuntime` in trusted host code: `authorize` approves the exact plan, `sign` invokes the selected provider, and `verify` checks the resulting signed file and signature evidence. Credentials stay in the host and must never be passed in arguments or logged. Only verified output is `Signed`; denial yields `Denied`, unverifiable/incomplete output yields `Incomplete`, and signer exceptions or ambiguous completion yield `Unknown`. The callback boundary is time-limited; signing is not retried.

These contracts do not implement native key provisioning or platform signing commands. The Rust API does not provide the deleted TypeScript workflow-step adapter; compose the module operation in caller-owned workflow code and supply a host implementation that validates its own signer and evidence.
