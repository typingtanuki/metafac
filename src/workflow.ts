export async function runReviewLoop(
  prompt: string,
  implement: (prompt: string) => Promise<void>,
  review: () => Promise<string>,
): Promise<void> {
  let implementationPrompt = prompt;
  let retries = 0;

  while (true) {
    await implement(implementationPrompt);
    const feedback = await review();
    if (feedback.trim() === "OK") {
      console.log("Review passed.");
      return;
    }
    if (retries === 5) throw new Error(`Review failed after 5 retries: ${feedback}`);
    retries++;
    console.log(`Review requested changes; retrying implementation (${retries}/5)...`);
    implementationPrompt = `${prompt}\n\nReviewer feedback:\n${feedback}`;
  }
}

export type WorkflowNode<T> = {
  id: string;
  dependsOn?: string[];
  run: (context: T) => Promise<void>;
};

export async function runWorkflow<T>(nodes: WorkflowNode<T>[], context: T): Promise<void> {
  const pending = new Map(nodes.map((node) => [node.id, node]));
  const completed = new Set<string>();

  while (pending.size) {
    const ready = [...pending.values()].filter((node) =>
      (node.dependsOn ?? []).every((id) => completed.has(id)),
    );
    if (!ready.length) throw new Error("Workflow contains a cycle or missing dependency");
    for (const node of ready) {
      console.log(`[workflow] ${node.id}: started`);
      try {
        await node.run(context);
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
