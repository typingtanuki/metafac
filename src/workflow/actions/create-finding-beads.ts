import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { FINDING_BEAD_IDS } from "../metadata.js";
import { checkpointWorkflowRun } from "../run-store.js";
import { requireClosedBead, requireReviewRepository, type ReviewBeadOptions } from "../review-bead-types.js";

const execFileAsync = promisify(execFile);

type ListedBead = { id: string };

function findingReference(beadId: string, title: string, description: string): string {
  // shortcut: exact-text keys and check-then-create dedupe sequential retries; canonicalize or enforce uniqueness if wording drift or concurrent creation becomes common.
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
  return (issues[0] as ListedBead | undefined)?.id;
}

export const createFindingBeadsAction: Action<ReviewBeadOptions> = {
  name: "Create finding beads",
  description: "Creates one linked open bug bead for each implementation gap found by review, without duplicating findings on retry.",
  async execute(options) {
    const repositoryPath = requireReviewRepository(options);
    const bead = requireClosedBead(options);
    const findings = options.findings;
    if (!findings?.length) return;
    const created = [...(options.context.metadata.get(FINDING_BEAD_IDS) as string[] | undefined ?? [])];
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
        const { stdout } = await execFileAsync("bd", [
          "-C", repositoryPath, "create", "--title", finding.title, "--description", finding.description,
          "--type", "bug", "--priority", "2", "--deps", `discovered-from:${bead.id}`, "--external-ref", externalRef, "--silent",
        ]);
        const id = stdout.trim();
        if (!id) throw new Error("Beads did not return the created issue ID");
        if (!created.includes(id)) created.push(id);
        options.context.metadata.set(FINDING_BEAD_IDS, [...created]);
        await checkpointWorkflowRun(options.context);
        console.log(`Created ${id}: ${finding.title}`);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Could not create finding bead${created.length ? ` (created or recovered: ${created.join(", ")})` : ""}: ${detail}`, { cause: error });
      }
    }
  },
};
