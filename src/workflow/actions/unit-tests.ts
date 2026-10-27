import { runUnitTests, type UnitTestOptions } from "../../integrations/unit-tests.js";
import type { Action } from "../types.js";

export const UNIT_TEST_RESULT = "unitTestResult";

export const runUnitTestsAction: Action<UnitTestOptions> = {
  name: "Run unit tests",
  description: "Detects the configured test framework and runs tests without embedding framework commands in the workflow.",
  async execute({ context, projectPath, framework, timeoutMs }) {
    context.metadata.set(UNIT_TEST_RESULT, await runUnitTests({ projectPath: projectPath ?? "", framework, timeoutMs }));
  },
};

