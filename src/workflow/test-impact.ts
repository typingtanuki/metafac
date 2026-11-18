export type TestImpactRule = Readonly<{ sourcePrefix: string; tests: readonly string[] }>;
export type TestImpactSelection = Readonly<{
  mode: "selected" | "fallback";
  selectedTests: readonly string[];
  rationale: readonly string[];
  fullSuiteRequired: true;
}>;

function normalizedPath(path: string, label: string): string {
  if (typeof path !== "string" || !path.trim() || path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => part === ".." || part === ".")) {
    throw new Error(`${label} must be a normalized repository-relative path`);
  }
  return path.replace(/\/$/, "");
}

/** Selects mapped tests only as an opt-in optimization; unknown coverage returns the configured safe fallback. */
export function selectImpactedTests(changedFiles: readonly string[], rules: readonly TestImpactRule[], fallbackTests: readonly string[]): TestImpactSelection {
  if (!fallbackTests.length || fallbackTests.some((test) => !normalizedPath(test, "Fallback test"))) throw new Error("A non-empty valid fallback test suite is required");
  const normalizedRules = rules.map((rule) => ({ sourcePrefix: normalizedPath(rule.sourcePrefix, "Source prefix"), tests: rule.tests.map((test) => normalizedPath(test, "Mapped test")) }));
  const tests = new Set<string>();
  const rationale: string[] = [];
  let unknown = changedFiles.length === 0;
  for (const changed of changedFiles) {
    const path = normalizedPath(changed, "Changed file");
    const matches = normalizedRules.filter((rule) => path === rule.sourcePrefix || path.startsWith(`${rule.sourcePrefix}/`));
    if (!matches.length || matches.some((rule) => rule.tests.length === 0)) {
      unknown = true;
      rationale.push(`${path}: unmapped or lacks a test mapping`);
      continue;
    }
    for (const rule of matches) {
      for (const test of rule.tests) tests.add(test);
      rationale.push(`${path}: mapped by ${rule.sourcePrefix}`);
    }
  }
  const selectedTests = unknown ? [...new Set(fallbackTests.map((test) => normalizedPath(test, "Fallback test")))].sort() : [...tests].sort();
  if (!selectedTests.length) throw new Error("Test impact selection produced no tests");
  return Object.freeze({ mode: unknown ? "fallback" : "selected", selectedTests: Object.freeze(selectedTests), rationale: Object.freeze(rationale), fullSuiteRequired: true });
}
