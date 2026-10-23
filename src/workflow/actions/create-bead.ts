import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_ID } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireFeaturePrompt, requireRepositoryPath, type FactoryOptions } from "../steps/types.js";

const execFileAsync = promisify(execFile);

export const createBeadAction: Action<FactoryOptions> = {
  name: "Create feature bead",
  description: "Creates or recovers the matching open Beads feature issue and stores its ID.",
  async execute(options) {
    const prompt = requireFeaturePrompt(options);
    const repositoryPath = requireRepositoryPath(options);
    const metadata = options.context.metadata;
    // shortcut: exact prompts and sequential lookup dedupe retries; use a Beads-side atomic key if parallel runs are introduced.
    const externalRef = `software-factory-feature:${createHash("sha256").update(prompt).digest("hex")}`;
    const existingResult = await execFileAsync("bd", ["-C", repositoryPath, "list", "--all", "--external-ref", externalRef, "--json"]);
    const existing: unknown = JSON.parse(existingResult.stdout);
    if (!Array.isArray(existing) || existing.some((issue) => !issue || typeof issue.id !== "string" || typeof issue.status !== "string")) {
      throw new Error("Beads returned invalid JSON while checking for an existing feature issue");
    }
    const active = existing.filter((issue) => issue.status !== "closed");
    if (active.length > 1) throw new Error(`Multiple active feature beads already match this request: ${active.map(({ id }) => id).join(", ")}`);
    if (active.length === 1) {
      if (active[0].status !== "open" && active[0].status !== "in_progress") {
        throw new Error(`Matching feature bead ${active[0].id} is ${active[0].status}; inspect it before continuing`);
      }
      metadata.set(BEAD_ID, active[0].id);
      await checkpointWorkflowRun(options.context);
      console.log(`Reusing matching feature bead ${active[0].id}`);
      return;
    }
    if (existing.length) throw new Error(`A closed feature bead already matches this request: ${existing.map(({ id }) => id).join(", ")}; inspect it before starting again`);

    const title = prompt.split(/\r?\n/, 1)[0].trim().slice(0, 100) || "Implement requested feature";
    const { stdout } = await execFileAsync("bd", [
      "-C", repositoryPath, "create", "--title", title, "--description", prompt, "--type", "feature", "--external-ref", externalRef, "--silent",
    ]);
    const id = stdout.trim();
    if (!id) throw new Error("Beads did not return the created issue ID");
    metadata.set(BEAD_ID, id);
    await checkpointWorkflowRun(options.context);
  },
};
