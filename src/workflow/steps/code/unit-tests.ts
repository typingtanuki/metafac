import { runUnitTestsAction } from "../../actions/unit-tests.js";
import type { Step } from "../../types.js";
import type { UnitTestOptions } from "../../../integrations/unit-tests.js";

export const runUnitTestsStep: Step<UnitTestOptions> = {
  name: "Run project tests",
  description: "Runs the selected test framework and records unit, browser, or end-to-end scope.",
  action: runUnitTestsAction,
};
