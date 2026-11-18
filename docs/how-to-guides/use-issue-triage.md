# Suggest issue categories and duplicates

`suggestIssueTriage` from `metafac/workflow/issue-triage` uses explicit keyword rules and token-set similarity over caller-supplied issue text. It returns category confidence, matching category evidence, likely duplicate candidates with shared terms and similarity, and human-review flags.

```ts
import { suggestIssueTriage } from "metafac/workflow/issue-triage";

const suggestion = suggestIssueTriage({
  issue: { id: "new", title: "Crash during export", body: "Export fails on Android" },
  candidates: existingIssues,
  duplicateThreshold: 0.3,
  lowConfidenceThreshold: 0.6,
});
if (suggestion.requiresHumanReview) requestIssueReview(suggestion);
```

This deterministic heuristic is not an LLM assessment, semantic duplicate detector, or issue tracker adapter. Supply an authorized, relevant candidate set; the function does not fetch issues or mutate them. Similarity is Jaccard overlap of normalized terms, so synonyms and paraphrases may be missed. Category explanations identify matched keywords or the fallback. Low-confidence results need review, and the result always has `closureAuthorized: false`; duplicate closure requires separate host policy and human decision.
