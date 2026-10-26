#!/usr/bin/env node
import { select } from "@inquirer/prompts";
import { runWorkflow } from "./workflow/runner.js";
import { availableWorkflows } from "./workflow/catalog.js";
import { formatWorkflowGraph, formatWorkflowRunDetail, workflowChoices } from "./workflow/presentation.js";
import { formatWorkflowMetrics } from "./workflow/metrics.js";
import { lookupWorkflowRun, recentWorkflowRuns } from "./workflow/run-store.js";
import { initializeRepository } from "./cli/init.js";
import { runConfiguredWorkflow } from "./cli/run.js";
import { formatMetafacPrime } from "./cli/prime.js";
import { loadRepositoryWorkflow } from "./cli/custom-workflow.js";

async function main(): Promise<void> {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--") args.shift();
    if (args[0] === "init") {
      if (args.length !== 1) throw new Error("Usage: metafac init");
      const result = await initializeRepository();
      console.log(`Initialized metafac agent guidance in ${result.repositoryPath}; installed skills: ${result.skills.join(", ")}${result.dependencyInstalled ? "; metafac local dev dependency ensured" : ""}.`);
      return;
    }
    if (args[0] === "prime") {
      if (args.length !== 1) throw new Error("Usage: metafac prime");
      console.log(formatMetafacPrime());
      return;
    }
    if (args[0] === "run") {
      if (args.length > 2) throw new Error("Usage: metafac run [workflow.ts]");
      if (args.length === 2) {
        const { workflow, repositoryPath } = await loadRepositoryWorkflow(args[1]!);
        await runWorkflow(workflow, { repositoryPath });
      } else await runConfiguredWorkflow();
      return;
    }
    if (args[0] === "check") {
      if (args.length !== 2) throw new Error("Usage: metafac check <workflow.ts>");
      const { workflow } = await loadRepositoryWorkflow(args[1]!);
      console.log(`Workflow "${workflow.name}" is valid.`);
      return;
    }
    if (args[0] === "show") {
      if (args.length !== 2) throw new Error("Usage: metafac show <run-id>");
      const lookup = await lookupWorkflowRun(args[1]!);
      if (lookup.status === "missing") throw new Error(`No workflow run found with ID ${args[1]}`);
      if (lookup.status === "corrupt") throw new Error(`Workflow run ${args[1]} is corrupt or unreadable`);
      console.log(formatWorkflowRunDetail(lookup.run));
      return;
    }
    if (args[0] === "metrics") {
      if (args.length > 2) throw new Error("Usage: metafac metrics [limit | run-id]");
      const selector = args[1];
      if (!selector) {
        console.log(formatWorkflowMetrics(await recentWorkflowRuns(10), "Metrics for the 10 most recent runs"));
      } else if (/^\d+$/.test(selector)) {
        console.log(formatWorkflowMetrics(await recentWorkflowRuns(Number(selector)), `Metrics for the ${selector} most recent runs`));
      } else if (/^[0-9a-f-]{36}$/i.test(selector)) {
        const lookup = await lookupWorkflowRun(selector);
        if (lookup.status === "missing") throw new Error(`No workflow run found with ID ${selector}`);
        if (lookup.status === "corrupt") throw new Error(`Workflow run ${selector} is corrupt or unreadable`);
        console.log(formatWorkflowMetrics([lookup.run], `Metrics for run ${selector}`));
      } else throw new Error("Usage: metafac metrics [limit | run-id]");
      return;
    }
    if (args[0] === "history") {
      const limit = args[1] === undefined ? 10 : Number(args[1]);
      const runs = await recentWorkflowRuns(limit);
      for (const run of runs) {
        console.log(`${run.startedAt}  ${run.status.padEnd(9)} ${run.workflowName}  ${run.id}`);
        console.log(`  Detail: metafac show ${run.id}`);
        console.log(`  Steps: ${run.steps.map(({ name, attempt, status }) => `${name}#${attempt}:${status}`).join(", ") || "none"}`);
        if (run.metadata.beadId) console.log(`  Bead: ${run.metadata.beadId}`);
        if (run.metadata.taskTrackerId) console.log(`  Task tracker: ${run.metadata.taskTrackerProvider ?? "unknown"} · ${run.metadata.taskTrackerId}`);
        if (run.metadata.commitId) console.log(`  Commit: ${run.metadata.commitId}`);
        if (run.metadata.findingBeadIds) console.log(`  Finding beads: ${(run.metadata.findingBeadIds as string[]).join(", ")}`);
        if (run.error) console.log(`  Error: ${run.error}`);
        for (const step of run.steps) if (step.error) console.log(`  ${step.name}: ${step.error}`);
        if (run.status !== "succeeded" && run.workflowName === "Implement feature" && typeof run.metadata.taskTrackerId === "string" && run.metadata.taskTrackerClosed !== true) {
          const provider = run.metadata.taskTrackerProvider ?? "unknown";
          const providerName = provider === "jira" ? "Jira" : provider === "github-projects" ? "GitHub Projects" : provider;
          console.log(`  Recovery (manual; no changes made): commit may have succeeded before ${providerName} task closure failed. Verify the commit above, inspect task ${run.metadata.taskTrackerId} in ${providerName}, and close it there if still open.`);
        }
        if (run.status !== "succeeded" && run.workflowName === "Implement feature" && typeof run.metadata.beadId === "string") {
          console.log("  Recovery (manual; no changes made): from the target repository, run `bd show " + run.metadata.beadId + "` and verify the issue.");
          if (typeof run.metadata.commitId === "string") {
            console.log(`  Verify the recorded commit with \`git show --stat ${run.metadata.commitId}\`.`);
            if (run.metadata.beadClosed !== true) console.log(`  If that commit is correct and the issue remains open, close it with \`bd close ${run.metadata.beadId} --reason "Implemented and committed by software factory"\`.`);
          } else {
            console.log("  No commit ID was recorded. Check `git status` and `git log` before retrying; a commit may have completed just before interruption.");
          }
        }
        if (run.status !== "succeeded" && Array.isArray(run.metadata.findingBeadIds) && run.metadata.findingBeadIds.length) {
          console.log(`  Recovery (manual; no changes made): from the target repository, inspect each created finding with \`bd show ${run.metadata.findingBeadIds.join(" ")}\`.`);
          console.log("  Rerunning the same review skips findings with matching stable external references.");
        }
      }
      if (!runs.length) console.log("No workflow runs found.");
      return;
    }
    if (args[0] !== undefined) throw new Error("Usage: metafac [init | prime | check <workflow.ts> | run [workflow.ts] | history [limit] | show <run-id> | metrics [limit | run-id]]");
    while (true) {
      const workflow = await select({
        message: "Choose a workflow",
        choices: workflowChoices(availableWorkflows),
      });
      console.log(`\n${formatWorkflowGraph(workflow)}\n`);
      const choice = await select({
        message: "Continue with this workflow?",
        choices: [
          { name: "Continue", value: "continue" },
          { name: "Back to workflow selection", value: "back" },
        ],
      });
      if (choice === "back") continue;
      await runWorkflow(workflow, {});
      return;
    }
  } catch (error) {
    if (error instanceof Error && error.name === "ExitPromptError") {
      console.log("Cancelled.");
      process.exitCode = 130;
    } else {
      console.error(`metafac: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}

await main();
