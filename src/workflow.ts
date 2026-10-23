export async function runReviewLoop(
  prompt: string,
  implement: (prompt: string) => Promise<void>,
  review: (priorFeedback: string[]) => Promise<string>,
): Promise<void> {
  const feedbackHistory: string[] = [];
  let retries = 0;

  while (true) {
    const implementationPrompt = feedbackHistory.length
      ? `${prompt}\n\nThe current implementation is in the working tree. Preserve useful existing work and address every item below. Do not repeat an approach that already failed.\n\nReviewer feedback:\n${feedbackHistory.map((item, index) => `${index + 1}. ${item}`).join("\n")}`
      : prompt;
    await implement(implementationPrompt);
    const feedback = await review(feedbackHistory);
    if (feedback.trim() === "OK") {
      console.log("Review passed.");
      return;
    }
    if (retries === 5) throw new Error(`Review failed after 5 retries: ${feedback}`);
    retries++;
    feedbackHistory.push(feedback);
    console.log(`Review requested changes; retrying implementation (${retries}/5)...`);
  }
}

export type WorkflowMetadata = Map<string, unknown>;

export type WorkflowNode<T> = {
  id: string;
  dependsOn?: string[];
  run: (context: T, metadata: WorkflowMetadata) => Promise<void>;
};

export async function runWorkflow<T>(nodes: WorkflowNode<T>[], context: T): Promise<void> {
  const pending = new Map(nodes.map((node) => [node.id, node]));
  const completed = new Set<string>();
  const metadata: WorkflowMetadata = new Map();

  while (pending.size) {
    const ready = [...pending.values()].filter((node) =>
      (node.dependsOn ?? []).every((id) => completed.has(id)),
    );
    if (!ready.length) throw new Error("Workflow contains a cycle or missing dependency");
    for (const node of ready) {
      console.log(`[workflow] ${node.id}: started`);
      try {
        await node.run(context, metadata);
      } catch (error) {
        console.error(`[workflow] ${node.id}: failed (${error instanceof Error ? error.message : String(error)})`);
        throw error;
      }
      completed.add(node.id);
      pending.delete(node.id);
      console.log(`[workflow] ${node.id}: completed`);
    }
  }
}
