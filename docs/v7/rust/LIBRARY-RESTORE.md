# Verify a shared Library Reference after restore

The local native preview preserves a Reference’s links to its SOP and recovered task delivery through an operator backup and restore. The focused check follows the [Library inventory](LIBRARY.md) and uses a fictional workspace on loopback.

From the repository root, run the test with Chrome and the installed standalone test dependencies. Supply the absolute path to a compiled native preview.

```sh
VERITAS_TEST_NATIVE=/absolute/path/to/vk node --test scripts/rust-reference/library-restore.test.mjs
```

The test uses the review and correction steps from the [retained browser delivery test](../../../standalone/test/deliveries.test.js). It publishes an actual Reference from the recovered task and links it to an SOP. The operator steps use `vk operator backup`, `verify`, `restore` and `reset`. The test starts the restored workspace separately and signs in through browser recovery.

Local Chrome verified the following outcomes on the native preview.

- The archive verified before restore. The original password and recovery key both failed on the restored workspace.
- The recovered owner, workspace, tasks, SOPs, deliveries and References retained their original identities and content. The SOP link opened the expected Reference, and **Open VK-1 results** opened the recovered delivery for the original task.
- Archiving that task in the restored workspace removed the source link while leaving the Reference readable. A second backup of the original workspace had the same digest as the first.

The fixture deletes its temporary workspaces and recovery files after the check. Live provider bindings and the signed Developer ID and App Store distributions require separate verification. For an authorized production restore, follow the [native archive recovery guide](NATIVE.md#compare-an-existing-server-archive).
