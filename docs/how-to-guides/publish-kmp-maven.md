# Plan and publish selected KMP Maven publications

**Use this guide when:** a Kotlin Multiplatform project needs an explicitly reviewed Gradle Maven publication plan and a separately authorized host-side publish.

```ts
import {
  planKmpMavenPublications,
  publishKmpMavenPublications,
  type KmpPublicationAuthorizationRequest,
} from "metafac/integrations/kmp-publications";
import type { HostSecretProvider } from "metafac/integrations/secret-command";

const plan = await planKmpMavenPublications({
  repositoryPath,
  destinationUrl: "https://repo.example.org/releases",
  tasks: [":shared:publishKotlinMultiplatformPublicationToReleasesRepository"],
});

const authorizeDestination = async (request: KmpPublicationAuthorizationRequest) =>
  request.destinationUrl === "https://repo.example.org/releases" &&
  request.repositoryPath === repositoryPath &&
  request.tasks.includes(":shared:publishKotlinMultiplatformPublicationToReleasesRepository") &&
  await operatorPolicy.approveExactPublication(request);

const credentials: HostSecretProvider = {
  async getAuthorizedSecret(request) {
    const allowed = request.operation.id === "kmp-maven-publication" &&
      request.operation.repositoryPath === repositoryPath &&
      request.operation.purpose === "Publish https://repo.example.org/releases tasks :shared:publishKotlinMultiplatformPublicationToReleasesRepository" &&
      request.secretName === "maven-publish-token" &&
      request.environmentVariable === "MAVEN_TOKEN" &&
      await operatorPolicy.approveExactSecretCommand({
        operation: request.operation,
        command: request.command,
        secretName: request.secretName,
        environmentVariable: request.environmentVariable,
      });
    return allowed ? operatorVault.read("maven-publish-token") : undefined;
  },
};

const result = await publishKmpMavenPublications(
  plan,
  [{ name: "maven-publish-token", environmentVariable: "MAVEN_TOKEN" }],
  authorizeDestination,
  credentials,
);
if (result.outcome !== "succeeded") {
  // Reconcile the exact repository/package/version before considering another attempt.
  throw new Error(`Publication requires reconciliation: ${result.outcome}`);
}
```

Select actual fully qualified tasks from the project's Gradle publication setup; task names are not inferred. KMP publications can exist for the root project and individual targets, and publishing a complete library may require selecting several tasks. Select every required task explicitly. The publisher rejects aggregate/local tasks and any unselected `PublishToMavenRepository` task in the resulting task graph. A Gradle init script also checks that every selected task is a Maven repository publication to the exact approved HTTPS URL. URLs with credentials, query, or fragment are rejected.

`planKmpMavenPublications` executes the selected tasks with Gradle `--dry-run`, retains a full log reference, and records the source fingerprint and timeout. A dry run does not sandbox project configuration: settings/build scripts and plugins still execute, and configuration-time side effects remain possible. Review and authorize the repository before planning. The caller-owned `createKmpMavenPublicationPlanStep` is useful for recording a plan in a workflow, but actual publishing is intentionally a direct host integration, not a workflow Action or agent-callable operation.

Publishing requires two separate decisions. `authorizeDestination` approves the exact repository, tasks, repository path, and source fingerprint. `HostSecretProvider` independently approves each named secret against the exact command and environment binding. Use operator-controlled credentials; never pass values to task arguments or workflow metadata. Child stdout/stderr are discarded and are never logged or returned. The publisher timeout is bounded to five minutes, and each credential authorization is bounded to 30 seconds.

The result includes the destination URL, selected tasks, source fingerprint/stability, exit code, timeout, and `outcome`. A launch error is `failed`; a timeout, nonzero exit, or source change is `unknown`, since some remote publications may already have succeeded. There is no automatic retry, rollback, or remote read-after-write check. Inspect the exact repository/package/version and compare published artifact digests with the intended artifacts before any separately authorized retry.

See the [step contract](../reference/steps/kmp-publications.md), [Kotlin Multiplatform publication documentation](https://kotlinlang.org/docs/multiplatform-publish-lib.html), [Gradle Maven publishing](https://docs.gradle.org/current/userguide/publishing_maven.html), [scoped secret contract](../reference/capabilities.md#caller-authorization-boundary), and [mutation recovery guidance](../reference/mutation-retries.md#recovery-for-external-delivery-operations).
