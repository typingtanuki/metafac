import { select } from "@inquirer/prompts";
import type { Action } from "../types.js";
import { listClosedBeads, parseClosedBeads, readClosedBead } from "../../integrations/beads-cli.js";
import { BEAD_ID } from "../metadata.js";
import { requireReviewRepository, type ReviewBeadOptions } from "../review-bead-types.js";

export { parseClosedBeads };

export const selectClosedBeadAction: Action<ReviewBeadOptions> = {
  name: "Select closed bead",
  description: "Lists closed beads in the selected repository and lets the user choose one to review.",
  async execute(options) {
    const repositoryPath = requireReviewRepository(options);
    const beads = await listClosedBeads(repositoryPath);
    if (!beads.length) throw new Error("No closed Beads issues with descriptions were found in this repository");
    const id = await select({
      message: "Choose a closed bead to review",
      choices: beads.map((bead) => ({ name: `${bead.id} — ${bead.title}`, value: bead.id })),
    });
    const bead = await readClosedBead(repositoryPath, id);
    if (!bead) throw new Error(`Selected Bead ${id} is no longer closed or could not be loaded`);
    options.bead = bead;
    options.context.metadata.set(BEAD_ID, bead.id);
  },
};
