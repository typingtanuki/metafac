# Artifact-based acceptance sample

`.metafac/scripts/artifact-uat-sample.ts` is a caller-owned workflow composition. It builds once with an explicit Gradle task, requires the successful stable-source evidence from that build, copies the selected artifact to a temporary directory, and runs the caller's acceptance command against `/workspace/artifact` in a selected Docker or Podman container. It records the artifact SHA-256, acceptance status, output summary, and command output path in workflow metadata (`artifactUat`).

```ts
import { createArtifactUatWorkflow } from "./artifact-uat-sample.js";

const workflow = createArtifactUatWorkflow("assembleDebug", "8.10");
```

Supply `repositoryPath`, `artifactPath`, `image`, and `command` as the workflow input. `artifactPath` can be repository-relative or absolute. The default container provider is Docker; set `provider: "podman"` when needed. The acceptance command runs in `/workspace`, where the copied artifact is named `artifact`.

The workflow does not install the artifact on a device or provision a runtime beyond the supplied image and command. The caller is responsible for pinning/trusting the image, selecting tests that exercise the artifact rather than rebuilding it, and authorizing container access. A container is not a security boundary from a privileged host daemon. The workflow compares the source fingerprint and artifact digest before and after acceptance; changed source or artifact fails the workflow. Test output files are managed by `runContainerCheck` and live under its configured temporary output directory.
