---

id: "configure-factory-policy"
title: "Configure versioned factory policy"
revision: 2
trailingNewlines: 1
description: "How-to for Configure versioned factory policy; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Configure versioned factory policy

Rust exposes strict JSON parsing, v1-to-v2 migration, and callback gating through `metafac::factory_policy`. `parse_factory_policy` returns a normalized `FactoryPolicy`; `run_with_factory_policy` invokes its callback only after validation succeeds.

```rust
use metafac::factory_policy::{parse_factory_policy, run_with_factory_policy};
use serde_json::json;

fn validate_policy() -> Result<(), String> {
    let input = json!({
        "version": 2,
        "workflowDefaults": {
            "maxAttempts": 3,
            "timeoutMs": 60000,
            "requiredChecks": ["tests"]
        },
        "approvedTools": ["runUnitTests"],
        "networkPolicy": {
            "mode": "allowlist",
            "allowedHosts": ["registry.example"]
        },
        "artifactRetentionDays": 30,
        "reviewGates": {
            "requireHumanBeforeRelease": true,
            "requireHumanForHighRisk": true
        }
    });
    let policy = parse_factory_policy(&input)?;
    assert_eq!(policy.value()["version"], 2);
    run_with_factory_policy(&input, |validated| {
        let _approved_tools = &validated.value()["approvedTools"];
    })?;
    Ok(())
}
```

Parsing rejects unsupported versions, unknown keys, invalid limits, and duplicate names. Version 1 migrates to normalized version 2. The callback is a caller-provided operation; policy fields and validation do not authorize tools, network access, retention, or review decisions. The host must enforce those controls at each consequential operation.
