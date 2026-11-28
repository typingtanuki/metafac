---

id: "use-container-checks"
title: "Use container build and test checks"
revision: 2
trailingNewlines: 1
description: "How-to for Use container build and test checks; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use container build and test checks

**Use this guide when:** a composed project-validation workflow needs a build or test command executed in a configured container.

## Configure a check

Add a `containerCheck` section to the target repository's `.software-factory.json`:

```json
{
  "containerCheck": {
    "image": "node:22",
    "command": ["npm", "test"],
    "isolation": {
      "network": "none",
      "memoryMb": 2048,
      "cpuCount": 2,
      "pidsLimit": 256,
      "mounts": [
        { "source": "build", "target": "/workspace/build", "readOnly": false }
      ],
      "environmentCredentials": []
    }
  }
}
```

The example expects the repository-relative `build` directory to exist. Isolated mount sources are resolved before execution and must remain inside the repository, including after symlink resolution.

Docker is detected before Podman unless `"provider"` selects one. Without `isolation`, behavior is unchanged: the whole repository is mounted writable at `/workspace` and the container has network access. Adding an `isolation` object opts into the restricted mode: `/workspace` is read-only, the container root filesystem is read-only, all Linux capabilities are dropped, privilege escalation is disabled, and `/tmp` is a bounded temporary filesystem. Network defaults to `none`; `bridge` enables container networking.

The isolated mode defaults to 2 GiB memory, 2 CPUs, and 256 processes. Configure `memoryMb` (64–65536), `cpuCount` (0.1–16), and `pidsLimit` (16–4096) to fit the task. Additional bind mounts require an existing repository-relative source and a normalized target under `/workspace`; sources that escape through `..` or symlinks are rejected. Mounts are read-only unless `"readOnly": false` is explicit. Use a nested writable build directory for generated files. `workspaceWritable: true` makes the entire `/workspace` bind writable while the container root stays read-only; reserve it for a private disposable per-work-item clone, not the source checkout.

Only names listed in `environmentCredentials` are forwarded from the factory process environment; no values are stored in `.software-factory.json` or added to the command arguments. The named variables must be set before execution. Keep this list empty unless the selected command and image are authorized to receive each credential.

Project validation runs this check only when it is explicitly included and `.software-factory.json` contains `containerCheck`; omitting the section requires no container runtime. The command's output is streamed to a retained temporary log and summaries include a bounded diagnostic and log reference. Runtime detection and execution use a two-minute default timeout with a five-minute maximum.

## Trust and side effects

These controls are defense in depth, not a security boundary or authorization decision. Containers share the host kernel; a privileged/rootful daemon, runtime vulnerability, untrusted image/command, or explicitly writable mount can still affect the host or expose mounted data. Review the image, command, mounts, network access, resource budget, and credential names as code/configuration before running. The legacy non-isolated mode remains writable and network-enabled. Pin image tags or digests according to supply-chain policy.

Use `ContainerRuntime` injection in tests instead of requiring a local daemon or downloading images.
