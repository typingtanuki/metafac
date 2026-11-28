---

id: "use-platform-workers"
title: "Dispatch work to an exact platform worker"
revision: 2
trailingNewlines: 1
description: "How-to for Dispatch work to an exact platform worker; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Dispatch work to an exact platform worker

Rust provides exact-platform dispatch through `metafac::platform_workers::execute_on_platform_worker`. Implement `PlatformWorkerPool` in the host: `select` returns a worker candidate and `execute` delegates the request to that worker. The library accepts a dispatch only when both OS and architecture exactly match; it does not supply a hosted pool, remote transport, credentials, or isolation.

Use `WorkerPlatform`, `WorkerOperatingSystem`, and `WorkerArchitecture` to specify the target, and `PlatformWorkerRequest` for executable, argument vector, working directory, and timeout. The timeout must be 1–300,000 ms. Results distinguish `Unavailable`, `Failed`, and `Succeeded`; a nonzero exit is `Failed`, and the provider may return an output reference.

The caller/provider remains responsible for authenticating the actual executor, safely transporting and interpreting commands, authorizing credentials, isolating workspaces, enforcing execution bounds, and retaining output. Do not silently fall back to a local or differently targeted worker. `metafac::platform::operating_system()` reports the crate's compile-target OS; it is distinct from worker selection.
