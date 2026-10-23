export const readOnlyReviewSessionOptions = {
  noTools: "all" as const,
  tools: ["read", "grep", "find", "ls"],
  excludeTools: ["mcp__*"],
};
