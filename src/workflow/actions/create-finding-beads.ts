import { createHash } from "node:crypto";
import { select } from "@inquirer/prompts";
import { z } from "zod";
import type { PluginEntryMetadata } from "../../plugins/types.js";
import type { Action } from "../types.js";
import { createFindingBead, findExistingFinding, listLinkedFindings } from "../../integrations/beads-cli.js";
import { FINDING_BEAD_IDS } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import type { ReviewBeadOptions, ReviewFinding } from "../review-bead-types.js";

type ExistingFinding = { id: string; title: string; description: string };
type DuplicateChoice = (finding: ReviewFinding, existing: ExistingFinding[]) => Promise<string | "new">;

function findingReference(beadId: string, title: string, description: string): string {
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

const inputSchema = z.object({
  repositoryPath: z.string().optional(),
  bead: z.object({ id: z.string(), title: z.string(), description: z.string(), acceptance_criteria: z.string().optional(), design: z.string().optional() }).optional(),
  findings: z.array(z.object({ title: z.string(), description: z.string() })).optional(),
});
const contextSchema = z.object({
  reviewRepositoryPath: z.string().optional(),
  closedBead: z.object({ id: z.string(), title: z.string(), description: z.string(), acceptance_criteria: z.string().optional(), design: z.string().optional() }).optional(),
  reviewFindings: z.array(z.object({ title: z.string(), description: z.string() })).optional(),
  findingBeadIds: z.array(z.string()).optional(),
});

export function createFindingBeadsAction(chooseExisting: DuplicateChoice = chooseExistingFinding): Action<ReviewBeadOptions, typeof inputSchema, typeof contextSchema> {
  return {
    id: "create-finding-beads",
    inputSchema,
    contextSchema,
    describe(): PluginEntryMetadata {
      return { title: "Create finding beads", summary: "Creates linked bug beads for review findings.", description: "Creates linked bug beads and asks before adding findings that may duplicate existing linked issues.", resultSchema: { type: "null" }, effects: ["remote-write", "local-execution"], credentials: [], requiredTools: ["bd"] };
    },
    async run(input, context, runtime) {
      if (!runtime) throw new Error("Create finding beads requires workflow runtime context");
      const repositoryPath = input.repositoryPath ?? context.reviewRepositoryPath;
      const bead = input.bead ?? context.closedBead;
      const findings = input.findings ?? context.reviewFindings;
      if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Repository path is missing");
      if (!bead?.id || !bead.title || typeof bead.description !== "string") throw new Error("Closed bead is missing");
      if (!findings?.length) return null;
      const metadata = runtime.workflowContext.metadata;
      const created = [...(context.findingBeadIds ?? [])];
      const existing = await listLinkedFindings(repositoryPath, bead.id);
      for (const finding of findings) {
        const externalRef = findingReference(bead.id, finding.title, finding.description);
        try {
          const existingId = await findExistingFinding(repositoryPath, externalRef);
          if (existingId) {
            if (!created.includes(existingId)) created.push(existingId);
            metadata.set(FINDING_BEAD_IDS, [...created]);
            await checkpointWorkflowRun(runtime.workflowContext);
            console.log(`Already created ${existingId}: ${finding.title}`);
            continue;
          }
          if (existing.length) {
            const choice = await chooseExisting(finding, existing);
            if (choice !== "new") {
              const match = existing.find((issue) => issue.id === choice);
              if (!match) throw new Error(`Selected unknown existing finding ${choice}`);
              if (!created.includes(match.id)) created.push(match.id);
              metadata.set(FINDING_BEAD_IDS, [...created]);
              await checkpointWorkflowRun(runtime.workflowContext);
              console.log(`Reused ${match.id} for: ${finding.title}`);
              continue;
            }
          }
          const id = await createFindingBead(repositoryPath, bead.id, finding, externalRef);
          if (!created.includes(id)) created.push(id);
          metadata.set(FINDING_BEAD_IDS, [...created]);
          await checkpointWorkflowRun(runtime.workflowContext);
          existing.push({ id, title: finding.title, description: finding.description });
          console.log(`Created ${id}: ${finding.title}`);
        } catch (error) {
          if (error instanceof Error && error.name === "ExitPromptError") throw error;
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(`Could not create finding bead${created.length ? ` (created or recovered: ${created.join(", ")})` : ""}: ${detail}`, { cause: error });
        }
      }
      return null;
    },
  };
}
