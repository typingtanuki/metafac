# Use container build and test checks

**Use this guide when:** a composed project-validation workflow needs a build or test command executed in a configured container.

## Configure a check

Add a `containerCheck` section to the target repository's `.software-factory.json`:

```json
{
  "containerCheck": {
    "image": "node:22",
    "command": ["npm", "test"]
  }
}
```

The factory auto-detects Docker first, then Podman. To select one explicitly, set `"provider": "docker"` or `"provider": "podman"`. The configured image is run with the repository mounted at `/workspace`, which is also the working directory. The command is passed as an argument array directly to the container runtime; no host shell is used.

When `containerCheck` is composed through the project-validation action, a successful command passes and a non-zero result fails validation with bounded evidence. Command output is streamed to a retained temporary log; direct results include `outputFile` and `lineCount`, while workflow context includes a concise summary and log path. This check runs only when a caller explicitly includes and configures it. Runtime detection and execution are timeout-bounded (two minutes by default, five-minute maximum). If `containerCheck` is omitted, no container runtime is required.

## Trust and side effects

Treat this configuration and the selected image as trusted code: the container gets a writable mount of the target repository and network access. The factory does not pass host environment variables into the container, but the configured command can modify repository files. In project validation, source fingerprint checks detect changes during checks and prevent approval until the tree is reviewed and validated again. The factory does not install Docker/Podman or pull/pin images for you; pin image tags or digests according to your supply-chain policy.

Use `ContainerRuntime` injection in tests instead of requiring a local daemon or downloading images.
