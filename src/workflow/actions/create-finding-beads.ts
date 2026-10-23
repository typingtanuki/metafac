import { createHash } from "node:crypto";
import { select } from "@inquirer/prompts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { FINDING_BEAD_IDS } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireClosedBead, requireReviewRepository, type ReviewBeadOptions, type ReviewFinding } from "../review-bead-types.js";

const execFileAsync = promisify(execFile);

type ExistingFinding = { id: string; title: string; description: string };
type DuplicateChoice = (finding: ReviewFinding, existing: ExistingFinding[]) => Promise<string | "new">;

function findingReference(beadId: string, title: string, description: string): string {
  // shortcut: exact-text keys avoid repeat API calls; wording variations ask the operator to reconcile linked findings.
  const hash = createHash("sha256").update(JSON.stringify([beadId, title, description])).digest("hex");
  return `software-factory-finding:${hash}`;
}

async function findExistingFinding(repositoryPath: string, externalRef: string): Promise<string | undefined> {
  const { stdout } = await execFileAsync("bd", ["-C", repositoryPath, "list", "--all", "--external-ref", externalRef, "--json"]);
  const issues: unknown = JSON.parse(stdout);
  if (!Array.isArray(issues) || issues.some((issue) => !issue || typeof issue.id !== "string")) {
    throw new Error("Beads returned invalid JSON while checking for an existing finding");
  }
  if (issues.length > 1) throw new Error(`Multiple Beads issues already use finding reference ${externalRef}: ${issues.map(({ id }) => id).join(", ")}`);
  return (issues[0] as { id: string } | undefined)?.id;
}

async function linkedFindings(repositoryPath: string, sourceBeadId: string): Promise<ExistingFinding[]> {
  const { stdout } = await execFileAsync("bd", ["-C", repositoryPath, "show", sourceBeadId, "--refs", "--json"]);
  const response: unknown = JSON.parse(stdout);
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("Beads returned invalid linked-issue data");
  }
  const references = (response as Record<string, unknown>)[sourceBeadId];
  if (references === undefined) return [];
  if (!Array.isArray(references)) throw new Error("Beads returned invalid linked-issue data");
  return references
    .filter((issue) => issue && issue.issue_type === "bug" && issue.dependency_type === "discovered-from")
    .map((issue) => {
      if (typeof issue.id !== "string" || typeof issue.title !== "string") throw new Error("Beads returned incomplete linked finding data");
      return { id: issue.id, title: issue.title, description: typeof issue.description === "string" ? issue.description : "" };
    });
}

const chooseExistingFinding: DuplicateChoice = async (finding, existing) => select({
  message: `Does “${finding.title}” match an existing finding?`,
  choices: [
    ...existing.map((issue) => ({ name: `Reuse ${issue.id} — ${issue.title}`, value: issue.id })),
    { name: "Create a new finding bead", value: "new" as const },
  ],
});

export function createFindingBeadsAction(chooseExisting: DuplicateChoice = chooseExistingFinding): Action<ReviewBeadOptions> {
  return {
    name: "Create finding beads",
    description: "Creates linked bug beads and asks before adding findings that may duplicate existing linked issues.",
    async execute(options) {
      const repositoryPath = requireReviewRepository(options);
      const bead = requireClosedBead(options);
      const findings = options.findings;
      if (!findings?.length) return;
      const created = [...(options.context.metadata.get(FINDING_BEAD_IDS) as string[] | undefined ?? [])];
      const existing = await linkedFindings(repositoryPath, bead.id);
      for (const finding of findings) {
        const externalRef = findingReference(bead.id, finding.title, finding.description);
        try {
          const existingId = await findExistingFinding(repositoryPath, externalRef);
          if (existingId) {
            if (!created.includes(existingId)) created.push(existingId);
            options.context.metadata.set(FINDING_BEAD_IDS, [...created]);
            await checkpointWorkflowRun(options.context);
            console.log(`Already created ${existingId}: ${finding.title}`);
            continue;
          }
          if (existing.length) {
            const choice = await chooseExisting(finding, existing);
            if (choice !== "new") {
              const match = existing.find((issue) => issue.id === choice);
              if (!match) throw new Error(`Selected unknown existing finding ${choice}`);
              if (!created.includes(match.id)) created.push(match.id);
              options.context.metadata.set(FINDING_BEAD_IDS, [...created]);
              await checkpointWorkflowRun(options.context);
              console.log(`Reused ${match.id} for: ${finding.title}`);
              continue;
            }
          }
          const { stdout } = await execFileAsync("bd", [
            "-C", repositoryPath, "create", "--title", finding.title, "--description", finding.description,
            "--type", "bug", "--priority", "2", "--deps", `discovered-from:${bead.id}`, "--external-ref", externalRef, "--silent",
          ]);
          const id = stdout.trim();
          if (!id) throw new Error("Beads did not return the created issue ID");
          if (!created.includes(id)) created.push(id);
          options.context.metadata.set(FINDING_BEAD_IDS, [...created]);
          await checkpointWorkflowRun(options.context);
          existing.push({ id, title: finding.title, description: finding.description });
          console.log(`Created ${id}: ${finding.title}`);
        } catch (error) {
          if (error instanceof Error && error.name === "ExitPromptError") throw error;
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(`Could not create finding bead${created.length ? ` (created or recovered: ${created.join(", ")})` : ""}: ${detail}`, { cause: error });
        }
      }
    },
  };
}
