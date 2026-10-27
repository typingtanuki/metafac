import { runUnitTestsAction } from "../../actions/unit-tests.js";
import type { Step } from "../../types.js";
import type { UnitTestOptions } from "../../../integrations/unit-tests.js";

export const runUnitTestsStep: Step<UnitTestOptions> = {
  name: "Run unit tests",
  description: "Runs the detected project's unit-test suite.",
  action: runUnitTestsAction,
};
