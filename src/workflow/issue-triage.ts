import { z } from "zod";

const issueSchema = z.object({ id: z.string().trim().min(1).max(300), title: z.string().trim().min(1).max(500), body: z.string().max(20_000).default("") }).strict();
const inputSchema = z.object({ issue: issueSchema, candidates: z.array(issueSchema).max(500), duplicateThreshold: z.number().min(0).max(1).default(0.35), lowConfidenceThreshold: z.number().min(0).max(1).default(0.6) }).strict();
export type IssueTriageInput = z.input<typeof inputSchema>;
export type IssueCategory = "bug" | "feature" | "task" | "question";
export type IssueTriageSuggestion = Readonly<{
  category: IssueCategory;
  classificationConfidence: number;
  classificationEvidence: readonly string[];
  duplicates: readonly Readonly<{ id: string; title: string; similarity: number; sharedTerms: readonly string[]; requiresHumanReview: boolean }>[];
  requiresHumanReview: boolean;
  closureAuthorized: false;
}>;

const STOP_WORDS = new Set(["about", "after", "also", "and", "are", "been", "before", "but", "can", "does", "for", "from", "have", "into", "issue", "its", "not", "that", "the", "this", "through", "with", "when", "where", "will"]);
const CLASSIFICATION_RULES: readonly { category: IssueCategory; terms: readonly string[] }[] = [
  { category: "bug", terms: ["bug", "broken", "crash", "error", "fails", "failure", "incorrect", "regression"] },
  { category: "feature", terms: ["add", "feature", "implement", "support", "introduce", "provide"] },
  { category: "question", terms: ["how", "why", "question", "clarify", "documentation"] },
];
function tokens(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g)?.filter((token) => !STOP_WORDS.has(token)) ?? []);
}

/** Suggests issue type and similar open records; it never mutates or closes an issue. */
export function suggestIssueTriage(value: IssueTriageInput): IssueTriageSuggestion {
  const input = inputSchema.parse(value);
  const description = `${input.issue.title} ${input.issue.body}`;
  const issueTerms = tokens(description);
  const matchedRule = CLASSIFICATION_RULES.find((rule) => rule.terms.some((term) => issueTerms.has(term)));
  const category = matchedRule?.category ?? "task";
  const classificationEvidence = matchedRule ? matchedRule.terms.filter((term) => issueTerms.has(term)) : ["No category-specific terms matched; defaulted to task."];
  const classificationConfidence = matchedRule ? Math.min(0.95, 0.7 + classificationEvidence.length * 0.1) : 0.4;
  const duplicates = input.candidates
    .filter((candidate) => candidate.id !== input.issue.id)
    .map((candidate) => {
      const candidateTerms = tokens(`${candidate.title} ${candidate.body}`);
      const sharedTerms = [...issueTerms].filter((term) => candidateTerms.has(term)).sort();
      const unionSize = new Set([...issueTerms, ...candidateTerms]).size;
      const similarity = unionSize === 0 ? 0 : sharedTerms.length / unionSize;
      return { id: candidate.id, title: candidate.title, similarity, sharedTerms };
    })
    .filter((candidate) => candidate.similarity >= input.duplicateThreshold)
    .sort((left, right) => right.similarity - left.similarity || left.id.localeCompare(right.id))
    .map((candidate) => Object.freeze({ ...candidate, sharedTerms: Object.freeze(candidate.sharedTerms), requiresHumanReview: candidate.similarity < input.lowConfidenceThreshold }));
  return Object.freeze({
    category,
    classificationConfidence,
    classificationEvidence: Object.freeze(classificationEvidence),
    duplicates: Object.freeze(duplicates),
    requiresHumanReview: classificationConfidence < input.lowConfidenceThreshold || duplicates.some((candidate) => candidate.requiresHumanReview),
    closureAuthorized: false,
  });
}
