---

id: "android-managed-devices"
title: "Android managed-device test operation"
revision: 2
trailingNewlines: 0
---

# Android managed-device test operation

There is no Rust workflow-step adapter or packaged workflow catalog. The Rust direct operation is [`run_android_managed_device_tests`](../../../rust/src/android_managed_devices.rs); see the [usage guide](../../how-tos/use-android-managed-devices.md) for its configuration and SDK requirements.

The operation runs caller-selected Gradle tasks and inventories their configured report files; it does not infer tasks, edit Android Gradle Plugin DSL, provision SDK packages, or configure Firebase Test Lab. Build logic, Gradle plugins, SDK provisioning, emulator creation, and Test Lab tasks are project-controlled effects. Callers must authorize execution and any cloud use.
