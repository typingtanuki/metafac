import { z } from "zod";

export type ContainerReleasePlan = {
  sourceRevision: string;
  destination: string;
  buildDefinition: string;
};
export type ContainerReleaseResult = {
  outcome: "published" | "denied" | "unknown";
  sourceRevision: string;
  destination: string;
  imageDigest: string;
  sbomDigest: string;
  signatureEvidence: string;
  pushedDigest?: string;
};
export type ContainerReleaseRuntime = {
  build: (plan: ContainerReleasePlan) => Promise<{ sourceRevision: string; imageDigest: string; sbomDigest: string }>;
  scan: (imageDigest: string, sbomDigest: string) => Promise<{ passed: boolean; scannedDigest: string }>;
  sign: (imageDigest: string) => Promise<{ signedDigest: string; signatureEvidence: string }>;
  authorize: (plan: ContainerReleasePlan, imageDigest: string, sbomDigest: string) => Promise<boolean>;
  push: (plan: ContainerReleasePlan, imageDigest: string) => Promise<{ pushedDigest: string }>;
};

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/iu);
const planSchema = z.object({
  sourceRevision: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu),
  destination: z.string().min(1).max(2048),
  buildDefinition: z.string().url(),
}).strict();

/** Runs trusted host callbacks; each stage must preserve the exact image digest. */
export async function releaseContainerImage(
  input: ContainerReleasePlan,
  runtime: ContainerReleaseRuntime,
): Promise<ContainerReleaseResult> {
  const plan = planSchema.parse(input);
  const built = await runtime.build(plan);
  if (z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu).parse(built.sourceRevision).toLowerCase() !== plan.sourceRevision.toLowerCase()) {
    throw new Error("Container build evidence used a different source revision");
  }
  const imageDigest = digestSchema.parse(built.imageDigest);
  const sbomDigest = digestSchema.parse(built.sbomDigest);
  const scan = await runtime.scan(imageDigest, sbomDigest);
  if (!scan.passed || digestSchema.parse(scan.scannedDigest) !== imageDigest) {
    throw new Error("Container image scan failed or scanned a different image digest");
  }
  const signature = await runtime.sign(imageDigest);
  if (digestSchema.parse(signature.signedDigest) !== imageDigest || !signature.signatureEvidence.trim()) {
    throw new Error("Container signature is incomplete or bound to a different image digest");
  }
  if (!(await runtime.authorize(plan, imageDigest, sbomDigest))) {
    return { outcome: "denied", ...plan, imageDigest, sbomDigest, signatureEvidence: signature.signatureEvidence };
  }
  try {
    const push = await runtime.push(plan, imageDigest);
    const pushedDigest = digestSchema.parse(push.pushedDigest);
    if (pushedDigest !== imageDigest) return { outcome: "unknown", ...plan, imageDigest, sbomDigest, signatureEvidence: signature.signatureEvidence };
    return { outcome: "published", ...plan, imageDigest, sbomDigest, signatureEvidence: signature.signatureEvidence, pushedDigest };
  } catch {
    return { outcome: "unknown", ...plan, imageDigest, sbomDigest, signatureEvidence: signature.signatureEvidence };
  }
}
