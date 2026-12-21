import {
  mkdirSync,
  renameSync,
  readdirSync,
  unlinkSync,
  rmSync,
  existsSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { backupWorkspace, verifyWorkspaceBackup } from "./store.js";

export function automaticBackups(dir, store) {
  const folder = join(dir, "automatic-backups");
  let last = null,
    error = false;
  return function checkBackup(now = new Date(), force = false) {
    const day = now.toISOString().slice(0, 10);
    if (!force && last === day && !error) return { last, error };
    const tmp = join(folder, randomUUID() + ".tmp");
    try {
      if (store.initial()) return { last, error };
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = join(folder, day + ".json");
      if (!existsSync(file)) {
        backupWorkspace(dir, tmp);
        verifyWorkspaceBackup(tmp);
        renameSync(tmp, file);
      } else verifyWorkspaceBackup(file);
      last = day;
      const copies = readdirSync(folder)
        .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
        .sort();
      for (const name of copies.slice(0, -7)) unlinkSync(join(folder, name));
      error = false;
    } catch {
      try {
        rmSync(tmp, { force: true });
      } catch {}
      if (!error)
        console.error(
          "Automatic backup or verification failed. Check the automatic-backups directory.",
        );
      error = true;
    }
    return { last, error };
  };
}
