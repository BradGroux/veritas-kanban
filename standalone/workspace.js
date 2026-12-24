import { fileURLToPath } from "node:url";
import {
  prepareTeam,
  backupWorkspace,
  restoreWorkspace,
  verifyWorkspaceBackup,
} from "./store.js";
process.umask(0o077);
const [action, file, destination] = process.argv.slice(2);
const dir =
  process.env.VERITAS_DATA || fileURLToPath(new URL(".data", import.meta.url));
try {
  if (
    (action === "plan-team" && process.argv.length === 7) ||
    (action === "enroll-team" && process.argv.length === 8)
  ) {
    console.log(JSON.stringify(prepareTeam(...process.argv.slice(3))));
  } else if (action === "backup" && file && !destination)
    console.log(JSON.stringify(backupWorkspace(dir, file)));
  else if (action === "verify" && file && process.argv.length === 4)
    console.log(JSON.stringify(verifyWorkspaceBackup(file)));
  else if (action === "restore" && file && destination)
    console.log(JSON.stringify(restoreWorkspace(file, destination)));
  else
    throw Error(
      "Usage: node workspace.js backup FILE | verify FILE | restore FILE NEW_DIRECTORY | plan-team NEW_DIRECTORY HOST NAME USER | enroll-team DIRECTORY HOST NAME USER WORKSPACE_ID",
    );
} catch (e) {
  console.error(
    e.code === "EEXIST"
      ? "Destination already exists. Choose a new path."
      : e.code === "ENROLLMENT_KEY_FAILED" || e.message.startsWith("Usage:")
        ? e.message
        : "Workspace operation failed. Verify the source, schema, manifest and destination permissions.",
  );
  process.exitCode = 1;
}
