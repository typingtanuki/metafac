export type FactoryOptions = {
  prompt: string;
  repositoryPath: string;
  commitPaths?: readonly string[];
};

export function requireFeaturePrompt(options: Partial<FactoryOptions>): string {
  if (!options.prompt?.trim()) throw new Error("Feature prompt is missing");
  return options.prompt;
}

export function requireRepositoryPath(options: Partial<FactoryOptions>): string {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is missing");
  return options.repositoryPath;
}
