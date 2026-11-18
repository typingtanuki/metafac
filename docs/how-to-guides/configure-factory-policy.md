# Configure versioned factory policy

`parseFactoryPolicy` and `runWithFactoryPolicy` from `metafac/integrations/factory-policy` validate strict versioned JSON before workflow execution. Version 2 declares workflow defaults, approved tools, network mode/host allowlist, artifact retention days, and human review gates. Unknown fields and unsupported versions fail closed. Version 1 is explicitly migrated to v2; enabled network access without an approved host is rejected.

`runWithFactoryPolicy` parses and validates before invoking the supplied runner, so invalid policy cannot start the run. This is configuration validation, not an authorization engine: hosts must enforce approved tools, network policy, retention, and review gates at each operation.
