// Compare against a local checkout of the documentation without network access.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { guidance, referenceStatus } from "./public/catalog.js";

const dir = process.argv[2];
if (!dir) throw Error("Provide a documentation directory.");
for (const item of guidance) {
  let revision = null;
  try {
    const raw = await readFile(join(dir, item.file));
    revision = createHash("sha1")
      .update("blob " + raw.length + "\0")
      .update(raw)
      .digest("hex");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const status = referenceStatus(item, new Date(), revision);
  console.log(item.file, status || "Current");
  if (status) process.exitCode = 1;
}
