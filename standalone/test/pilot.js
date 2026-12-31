import { PNG } from "pngjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const labels = [
  "personal-welcome",
  "personal-title-only",
  "offline-pricing",
  "offline-reopened",
  "welcome",
  "title-only",
  "pricing",
  "pricing-approved",
  "pricing-recovered",
  "changes-requested",
  "review-history",
  "restored-procedure",
];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function evidence() {
  const files = [
    ...(await readdir(".")).filter((name) => /\.[cm]?js$/.test(name)).sort(),
    "package.json",
    "package-lock.json",
    "test/walkthrough.test.js",
    "test/support.js",
    "test/pilot.js",
    ...(await readdir("public")).sort().map((name) => "public/" + name),
  ];
  const hashes = {};
  for (const file of files) hashes[file] = digest(await readFile(file));
  if (process.env.VERITAS_TEST_NATIVE)
    hashes.nativeExecutable = digest(await readFile(process.env.VERITAS_TEST_NATIVE));
  return hashes;
}

// Read only locally selected paths, never paths supplied by the manifest.
export async function verifyPilot(dir) {
  const report = JSON.parse(
    await readFile(join(dir, "walkthrough.json"), "utf8"),
  );
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.requests, []);
  assert.deepEqual(
    report.steps.map((step) => step.label),
    labels,
  );
  const files = await evidence();
  assert.deepEqual(Object.keys(report.files).sort(), Object.keys(files).sort());
  for (const [name, hash] of Object.entries(files))
    assert.equal(report.files[name], hash, name);
  const captures = (await readdir(dir))
    .filter((name) => name.endsWith(".png"))
    .sort();
  assert.deepEqual(captures, labels.map((label) => label + ".png").sort());
  let previous = 0;
  const disconnected = new Set([
    "personal-title-only",
    "offline-pricing",
    "offline-reopened",
  ]);
  for (const { label, sha256, elapsedMs, offline } of report.steps) {
    assert.equal(
      offline,
      disconnected.has(label),
      "Unexpected network state at " + label,
    );
    assert(
      Number.isSafeInteger(elapsedMs) && elapsedMs >= previous,
      "Invalid timing at " + label,
    );
    previous = elapsedMs;
    const image = await readFile(join(dir, label + ".png"));
    assert.equal(digest(image), sha256, label);
    let capture;
    try {
      capture = PNG.sync.read(image);
    } catch (cause) {
      throw new Error("Invalid PNG at " + label, { cause });
    }
    const { width, height } = capture;
    assert(width >= 1280 && height >= 900, "Incomplete capture at " + label);
  }
  return { files: Object.keys(files).length, screenshots: labels.length };
}

if (import.meta.main) {
  assert.ok(process.argv[2], "Pass the walkthrough directory");
  console.log(await verifyPilot(process.argv[2]));
}
