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
      await node.run(context);
      completed.add(node.id);
      pending.delete(node.id);
    }
  }
}
