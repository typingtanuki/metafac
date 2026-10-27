import type { StaticAnalysisRuntime } from "../src/integrations/static-analysis.js";
import { createStaticAnalysisStep } from "../src/workflow/steps/code/static-analysis.js";

export const staticAnalysisTechnologies = ["java-gradle", "pnpm", "npm", "jest", "kotlin-gradle", "kmp-gradle"] as const;
export type StaticAnalysisTechnology = typeof staticAnalysisTechnologies[number];

const commands = {
  "java-gradle": { name: "Checkstyle", file: "java", args: ["-classpath", "gradle/wrapper/gradle-wrapper.jar", "org.gradle.wrapper.GradleWrapperMain", "checkstyleMain"] },
  pnpm: { name: "ESLint", file: "node", args: ["node_modules/eslint/bin/eslint.js", "."] },
  npm: { name: "ESLint", file: "node", args: ["node_modules/eslint/bin/eslint.js", "."] },
  jest: { name: "ESLint tests", file: "node", args: ["node_modules/eslint/bin/eslint.js", "test"] },
  "kotlin-gradle": { name: "Detekt", file: "java", args: ["-classpath", "gradle/wrapper/gradle-wrapper.jar", "org.gradle.wrapper.GradleWrapperMain", "detekt"] },
  "kmp-gradle": { name: "Detekt", file: "java", args: ["-classpath", "gradle/wrapper/gradle-wrapper.jar", "org.gradle.wrapper.GradleWrapperMain", "detektAll"] },
} satisfies Record<StaticAnalysisTechnology, { name: string; file: string; args: string[] }>;

/** Example step configurations; install/configure each analyzer and its Gradle task in the target project. */
export function createTechnologyStaticAnalysisExamples(runtime: StaticAnalysisRuntime = {}) {
  return Object.fromEntries(staticAnalysisTechnologies.map((technology) => [
    technology,
    createStaticAnalysisStep(commands[technology], runtime),
  ])) as Record<StaticAnalysisTechnology, ReturnType<typeof createStaticAnalysisStep>>;
}
