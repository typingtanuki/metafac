import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { planKmpMavenPublications, publishKmpMavenPublications, publicationGuardInitScript } from "../src/integrations/kmp-publications.js";
import { createKmpMavenPublicationPlanStep, KMP_MAVEN_PUBLICATION_PLANS } from "../src/workflow/steps/code/kmp-publications.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const execFileAsync = promisify(execFile);
const task = ":lib:publishJvmPublicationToStagingRepository";
async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kmp-pubs-test-"));
  await mkdir(join(root, "lib"), { recursive: true });
  await writeFile(join(root, "settings.gradle"), "include 'lib'\n");
  await writeFile(join(root, "lib", "build.gradle"), "");
  await execFileAsync("git", ["init", "-q"], { cwd: root });
  await execFileAsync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "add", "-A"], { cwd: root });
  await execFileAsync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

test("plans exact selected dry-run tasks and returns immutable evidence", async () => {
  const root = await repository();
  try {
    let command: { file: string; args: string[]; cwd: string } | undefined;
    const plan = await planKmpMavenPublications({ repositoryPath: root, destinationUrl: "https://repo.example/maven", tasks: [task] }, { run: async (file, args, cwd) => { command = { file, args, cwd }; return { exitCode: 0, outputFile: "/tmp/gradle.log", lineCount: 4 }; } });
    assert.equal(command?.cwd, root);
    assert.deepEqual(command?.args.filter((arg) => arg.startsWith(":")), [task]);
    assert.ok(command?.args.includes("--dry-run"));
    if (process.platform === "win32") {
      assert.equal(command?.file, process.env.ComSpec ?? "cmd.exe");
      assert.match(command?.args[3] ?? "", /^"gradle(?:w)?\.bat --init-script=\.kmp-publication-guard-[a-f0-9-]+\.gradle --dry-run /u);
    } else {
      assert.equal(command?.file, "gradle");
    }
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.tasks));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("accepts root-project publication tasks", async () => {
  const root = await repository();
  try {
    const rootTask = ":publishJvmPublicationToReleasesRepository";
    const plan = await planKmpMavenPublications(
      { repositoryPath: root, destinationUrl: "https://repo.example/releases", tasks: [rootTask] },
      { run: async () => ({ exitCode: 0 }) },
    );
    assert.deepEqual(plan.tasks, [rootTask]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects source changes made during the publication dry-run", async () => {
  const root = await repository();
  try {
    await assert.rejects(
      planKmpMavenPublications(
        { repositoryPath: root, destinationUrl: "https://repo.example/releases", tasks: [task] },
        { run: async () => { await writeFile(join(root, "lib", "build.gradle"), "changed during dry-run"); return { exitCode: 0 }; } },
      ),
      /source changed during publication plan/u,
    );
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("records publication plan from the caller-owned workflow step", async () => {
  const root = await repository();
  try {
    const context: WorkflowContext = {
      id: "kmp-publication",
      workflowName: "KMP publication",
      startedAt: new Date().toISOString(),
      status: "running",
      steps: [],
      metadata: new Map(),
    };
    const step = createKmpMavenPublicationPlanStep(
      { destinationUrl: "https://repo.example/releases", tasks: [task] },
      { run: async () => ({ exitCode: 0 }) },
    );
    await invokeAction(step.action!, { repositoryPath: root }, context);
    const plans = context.metadata.get(KMP_MAVEN_PUBLICATION_PLANS) as Array<{ tasks: string[] }>;
    assert.deepEqual(plans[0]!.tasks, [task]);
    assert.deepEqual(step.action!.describe().requiredTools, ["Gradle wrapper or installed Gradle"]);
    assert.deepEqual(step.action!.describe().effects, ["local-execution", "local-write"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects unsafe repository, task, and destination inputs", async () => {
  const root = await repository();
  try {
    for (const input of [
      { repositoryPath: "relative", destinationUrl: "https://repo.example", tasks: [task] },
      { repositoryPath: root, destinationUrl: "http://repo.example", tasks: [task] },
      { repositoryPath: root, destinationUrl: "https://user:pass@repo.example", tasks: [task] },
      { repositoryPath: root, destinationUrl: "https://repo.example", tasks: ["publish"] },
      { repositoryPath: root, destinationUrl: "https://repo.example", tasks: [":publishAllPublicationsToStagingRepository"] },
      { repositoryPath: root, destinationUrl: "https://repo.example", tasks: [":lib:publishJvmPublicationToMavenLocal"] },
      { repositoryPath: root, destinationUrl: "https://repo.example", tasks: [task, task] },
    ]) await assert.rejects(planKmpMavenPublications(input, { run: async () => ({ exitCode: 0 }) }));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("destination denial precedes secret provider", async () => {
  const root = await repository();
  try {
    const plan = await planKmpMavenPublications({ repositoryPath: root, destinationUrl: "https://repo.example/maven", tasks: [task] }, { run: async () => ({ exitCode: 0 }) });
    let providerCalls = 0;
    await assert.rejects(publishKmpMavenPublications(plan, [{ name: "repo", environmentVariable: "MAVEN_TOKEN" }], async () => false, { getAuthorizedSecret: async () => { providerCalls++; return "secret"; } }));
    assert.equal(providerCalls, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rejects stale plan before authorization", async () => {
  const root = await repository();
  try {
    const plan = await planKmpMavenPublications({ repositoryPath: root, destinationUrl: "https://repo.example/maven", tasks: [task] }, { run: async () => ({ exitCode: 0 }) });
    await writeFile(join(root, "changed"), "change");
    let authorized = false;
    await assert.rejects(publishKmpMavenPublications(plan, [], async () => { authorized = true; return true; }, { getAuthorizedSecret: async () => undefined }));
    assert.equal(authorized, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rechecks source after destination authorization and before secret access", async () => {
  const root = await repository();
  try {
    const plan = await planKmpMavenPublications({ repositoryPath: root, destinationUrl: "https://repo.example/maven", tasks: [task] }, { run: async () => ({ exitCode: 0 }) });
    let providerCalls = 0;
    await assert.rejects(
      publishKmpMavenPublications(
        plan,
        [{ name: "repo", environmentVariable: "MAVEN_TOKEN" }],
        async () => { await writeFile(join(root, "changed-after-approval"), "change"); return true; },
        { getAuthorizedSecret: async () => { providerCalls++; return "secret"; } },
      ),
      /changed after destination authorization/u,
    );
    assert.equal(providerCalls, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("guard contains registered-task and literal destination checks", () => {
  const script = publicationGuardInitScript("https://repo.example/$literal", [task]);
  assert.match(script, /taskGraph\.whenReady/);
  assert.match(script, /PublishToMavenRepository/);
  assert.match(script, /expectedUrl/);
  assert.match(script, /Unselected Maven publication task/);
  assert.ok(script.includes("expectedUrl = 'https://repo.example/$literal'"));
});

test("publish keeps guard through secure invocation and discards output", { skip: process.platform === "win32" }, async () => {
  const root = await repository();
  try {
    const wrapper = join(root, "gradlew");
    await writeFile(wrapper, `#!/bin/sh\nscript=$(printf '%s\\n' "$@" | sed -n 's/^--init-script=//p')\ntest -f "${root}/$script" || exit 88\nprintf '%s' "$MAVEN_TOKEN" >&2\nexit 0\n`);
    await chmod(wrapper, 0o755);
    const plan = await planKmpMavenPublications({ repositoryPath: root, destinationUrl: "https://repo.example/maven", tasks: [task] }, { run: async () => ({ exitCode: 0 }) });
    const result = await publishKmpMavenPublications(plan, [{ name: "repo", environmentVariable: "MAVEN_TOKEN" }], async () => true, { getAuthorizedSecret: async () => "must-not-leak" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.outcome, "succeeded");
    assert.equal(result.sourceStable, true);
    assert.equal("stdout" in result, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("timed-out publication reports unknown after one invocation", { skip: process.platform === "win32" }, async () => {
  const root = await repository();
  const invocationMarker = join(tmpdir(), `metafac-publish-invocations-${randomUUID()}`);
  try {
    const wrapper = join(root, "gradlew");
    await writeFile(wrapper, `#!/bin/sh\nprintf x >> "${invocationMarker}"\nexec sleep 3\n`);
    await chmod(wrapper, 0o755);
    const plan = await planKmpMavenPublications({
      repositoryPath: root,
      destinationUrl: "https://repo.example/maven",
      tasks: [task],
      timeoutMs: 1_000,
    }, { run: async () => ({ exitCode: 0 }) });

    const result = await publishKmpMavenPublications(
      plan,
      [{ name: "repo", environmentVariable: "MAVEN_TOKEN" }],
      async () => true,
      { getAuthorizedSecret: async () => "token" },
    );

    assert.equal(result.outcome, "unknown");
    assert.equal(result.timedOut, true);
    assert.equal(await readFile(invocationMarker, "utf8"), "x");
  } finally {
    await Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(invocationMarker, { force: true }),
    ]);
  }
});
