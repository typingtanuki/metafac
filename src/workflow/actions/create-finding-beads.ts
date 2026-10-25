import { createHash } from "node:crypto";
import { select } from "@inquirer/prompts";
import type { Action } from "../types.js";
import { createFindingBead, findExistingFinding, listLinkedFindings } from "../../integrations/beads-cli.js";
import { FINDING_BEAD_IDS } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireClosedBead, requireReviewRepository, type ReviewBeadOptions, type ReviewFinding } from "../review-bead-types.js";

type ExistingFinding = { id: string; title: string; description: string };
type DuplicateChoice = (finding: ReviewFinding, existing: ExistingFinding[]) => Promise<string | "new">;

function findingReference(beadId: string, title: string, description: string): string {
  // shortcut: exact-text keys avoid repeat API calls; wording variations ask the operator to reconcile linked findings.
  const hash = createHash("sha256").update(JSON.stringify([beadId, title, description])).digest("hex");
  return `software-factory-finding:${hash}`;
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
      const existing = await listLinkedFindings(repositoryPath, bead.id);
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
          const id = await createFindingBead(repositoryPath, bead.id, finding, externalRef);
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
