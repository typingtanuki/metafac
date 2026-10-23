export type ClosedBead = {
  id: string;
  title: string;
  description: string;
  acceptance_criteria?: string;
  design?: string;
};

export type ReviewFinding = { title: string; description: string };

export type ReviewBeadOptions = {
  repositoryPath: string;
  bead: ClosedBead;
  findings: ReviewFinding[];
};

export function requireReviewRepository(options: Partial<ReviewBeadOptions>): string {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is missing");
  return options.repositoryPath;
}

export function requireClosedBead(options: Partial<ReviewBeadOptions>): ClosedBead {
  if (!options.bead?.id || !options.bead.title || typeof options.bead.description !== "string") throw new Error("Closed bead is missing");
  return options.bead;
}
