import { runGradleTestsAction } from "../../actions/gradle-tests.js";
import type { Step } from "../../types.js";
import type { GradleTestOptions } from "../../../integrations/gradle-tests.js";

export const runGradleTestsStep: Step<GradleTestOptions> = {
  name: "Run Gradle tests",
  description: "Runs the Gradle test task and shows a bounded output tail.",
  action: runGradleTestsAction,
};
