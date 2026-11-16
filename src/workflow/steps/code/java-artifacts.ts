import { z } from "zod";
import {
  createJpackageInstaller,
  verifyJarSignature,
  type CreateJpackageInstallerOptions,
  type JarSignatureResult,
  type JavaArtifactsRuntime,
  type JpackageInstallerResult,
  type VerifyJarSignatureOptions,
} from "../../../integrations/java-artifacts.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const JAVA_JAR_SIGNATURE_RESULTS = "javaJarSignatureResults";
export const JPACKAGE_INSTALLER_RESULTS = "jpackageInstallerResults";
const inputSchema = z.object({ repositoryPath: z.string().min(1).describe("Repository containing selected Java artifacts.") })
  .describe("Repository for Java artifact verification or packaging.");
const contextSchema = z.object({}).describe("Java artifact operations need no prior workflow context.");

type JarSelection = Omit<VerifyJarSignatureOptions, "repositoryPath">;
type JpackageSelection = Omit<CreateJpackageInstallerOptions, "repositoryPath">;

/** Verifies JAR signature integrity without asserting publisher identity or trust. */
export function createJarSignatureVerificationStep(selection: JarSelection, runtime: JavaArtifactsRuntime = {}): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection });
  const description = `Verifies the signature of ${scopedSelection.jarPath}; publisher identity and trust are not assessed.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "verify-jar-signature",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Verify JAR signature",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "read-only"],
      credentials: [],
      requiredTools: ["jarsigner"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("JAR signature verification requires workflow runtime context");
      const result: JarSignatureResult = await verifyJarSignature({ repositoryPath: input.repositoryPath, ...scopedSelection }, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(JAVA_JAR_SIGNATURE_RESULTS);
      metadata.set(JAVA_JAR_SIGNATURE_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.signatureVerified) throw new Error(`JAR signature verification failed for digest ${result.artifactSha256}`);
      return null;
    },
  };
  return { name: "Verify JAR signature", description, action };
}

/** Packages an explicitly selected application into one native installer. */
export function createJpackageInstallerStep(selection: JpackageSelection, runtime: JavaArtifactsRuntime = {}): Step<FactoryOptions> {
  const scopedSelection = Object.freeze({ ...selection });
  const description = `Creates a ${scopedSelection.format} installer for ${scopedSelection.appName} in ${scopedSelection.destinationDirectory}.`;
  const action: Action<FactoryOptions, typeof inputSchema, typeof contextSchema> = {
    id: "create-jpackage-installer",
    inputSchema,
    contextSchema,
    describe: () => ({
      title: "Create jpackage installer",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["jpackage"],
    }),
    async run(input, _context, workflowRuntime) {
      if (!workflowRuntime) throw new Error("Jpackage installer creation requires workflow runtime context");
      const result: JpackageInstallerResult = await createJpackageInstaller({ repositoryPath: input.repositoryPath, ...scopedSelection }, runtime);
      const metadata = workflowRuntime.workflowContext.metadata;
      const previous = metadata.get(JPACKAGE_INSTALLER_RESULTS);
      metadata.set(JPACKAGE_INSTALLER_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`Jpackage installer creation failed: ${result.summary}`);
      return null;
    },
  };
  return { name: "Create jpackage installer", description, action };
}
