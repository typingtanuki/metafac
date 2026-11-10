import { createNodePackageManagerAction } from "../../actions/node-package-manager.js";
import type { NodePackageManager, NodePackageManagerOptions, NodePackageManagerRuntime, NodePackageScript } from "../../../integrations/node-package-manager.js";
import type { Step } from "../../types.js";

const scripts: readonly NodePackageScript[] = ["test", "build", "lint"];

/** Creates caller-owned steps that run the selected package manager's test, build, and lint scripts. */
export function createNodePackageManagerSteps(
  packageManager: NodePackageManager,
  runtime: NodePackageManagerRuntime = {},
): Step<NodePackageManagerOptions>[] {
  return scripts.map((script) => {
    const action = createNodePackageManagerAction(packageManager, script, runtime);
    const { title, description } = action.describe();
    return { name: title, description, action };
  });
}
