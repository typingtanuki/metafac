import { select } from "@inquirer/prompts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Action } from "../types.js";
import { BEAD_ID } from "../metadata.js";
import { requireReviewRepository, type ClosedBead, type ReviewBeadOptions } from "../review-bead-types.js";

const execFileAsync = promisify(execFile);

export function parseClosedBeads(output: string): ClosedBead[] {
  const issues: unknown = JSON.parse(output);
  if (!Array.isArray(issues)) throw new Error("Beads returned an invalid closed-issue list");
  return issues.filter((issue) =>
    issue && typeof issue === "object" && typeof issue.id === "string" && typeof issue.title === "string" && issue.status === "closed",
  ).map((issue) => ({
    id: issue.id,
    title: issue.title,
    description: typeof issue.description === "string" ? issue.description : "",
    ...(typeof issue.acceptance_criteria === "string" && { acceptance_criteria: issue.acceptance_criteria }),
    ...(typeof issue.design === "string" && { design: issue.design }),
  }));
}

export const selectClosedBeadAction: Action<ReviewBeadOptions> = {
  name: "Select closed bead",
  description: "Lists closed beads in the selected repository and lets the user choose one to review.",
  async execute(options) {
    const repositoryPath = requireReviewRepository(options);
    const { stdout } = await execFileAsync("bd", ["-C", repositoryPath, "list", "--status", "closed", "--json", "-n", "0"]);
    const beads = parseClosedBeads(stdout);
    if (!beads.length) throw new Error("No closed Beads issues with descriptions were found in this repository");
    const id = await select({
      message: "Choose a closed bead to review",
      choices: beads.map((bead) => ({ name: `${bead.id} — ${bead.title}`, value: bead.id })),
    });
    const { stdout: detailOutput } = await execFileAsync("bd", ["-C", repositoryPath, "show", id, "--json"]);
    const [bead] = parseClosedBeads(detailOutput);
    if (!bead || bead.id !== id) throw new Error(`Selected Bead ${id} is no longer closed or could not be loaded`);
    options.bead = bead;
    options.context.metadata.set(BEAD_ID, bead.id);
  },
};
