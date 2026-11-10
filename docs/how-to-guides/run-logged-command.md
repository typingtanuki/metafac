# Run a command with a retained output log

`runLoggedCommand` runs one executable with an argument array and no shell. It redirects combined stdout and stderr into a unique temporary file, counts output lines, and prints only the last 30 lines by default plus the full log path and exit code. `tailLines` changes only the displayed tail; the complete file remains available.

```ts
import { runLoggedCommand } from "metafac/integrations/command-output";

const result = await runLoggedCommand({
  file: "pnpm",
  args: ["test"],
  cwd: process.cwd(),
  tailLines: 20,
});
if (result.exitCode !== 0) {
  throw new Error(`Command failed; full output: ${result.outputFile}`);
}
```

The result contains `exitCode`, `outputFile`, `lineCount`, and the printed `tail`. The wrapper does not treat a nonzero exit as an exception; callers decide whether that status should fail their operation. Workflow Actions should throw when failure must stop the graph.

Command output is untrusted and may contain sensitive data. Review the command and repository before execution, and treat both the displayed tail and retained file accordingly.
