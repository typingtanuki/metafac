---

id: "use-compiler-steps"
title: "Run a compiler operation"
revision: 2
trailingNewlines: 1
description: "How-to for Run a compiler operation; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run a compiler operation

`metafac::compilers::run_compiler` detects a supported compiler or uses an explicit `CompilerTool`, then returns a normalized `CompileResult`. Supported tools are TypeScript (`tsc --noEmit`), Gradle, and Java (`javac`). Detection prefers Gradle build files, then `tsconfig.json`, then Java sources.

```rust
use metafac::compilers::{run_compiler, CompilerOptions};
use std::path::PathBuf;

let result = run_compiler(&CompilerOptions {
    project_path: PathBuf::from("/workspace/project"),
    compiler: None,
    timeout_ms: None,
})?;
if !result.passed {
    eprintln!("{}; log: {:?}", result.summary, result.output_file);
}
```

Compiler commands stream output to a retained temporary log and return its path and line count with a concise summary. The default timeout is one minute and the maximum is five minutes. Missing tools, unsupported configurations, and timeouts fail explicitly; they are not reported as successful builds.

For workflow composition, call `run_compiler` from an application-owned `WorkflowAction` or evaluate its result in a caller-owned `WorkflowCheck`. The Rust crate has no `compileProjectStep` adapter. The operation itself does not compare source fingerprints before and after execution.
