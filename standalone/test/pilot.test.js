import { PNG } from "pngjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import test from "node:test";
import { evidence, verifyPilot } from "./pilot.js";

test("Pilot review rejects incomplete source lists, changed captures and unexpected browser requests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vk-pilot-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = await evidence();
  const steps = [];
  const image = PNG.sync.write(
    new PNG({ width: 1280, height: 900, fill: true }),
  );
  for (const label of [
    "personal-welcome",
    "personal-title-only",
    "offline-newsletter",
    "offline-reopened",
    "welcome",
    "title-only",
    "newsletter",
    "newsletter-approved",
    "newsletter-recovered",
    "changes-requested",
    "review-history",
    "restored-procedure",
  ]) {
    await writeFile(join(dir, label + ".png"), image);
    steps.push({
      label,
      elapsedMs: steps.length * 100,
      offline: steps.length >= 1 && steps.length <= 3,
      sha256: createHash("sha256").update(image).digest("hex"),
    });
  }
  const manifest = async (changes) =>
    writeFile(
      join(dir, "walkthrough.json"),
      JSON.stringify({
        files,
        steps,
        errors: [],
        requests: [],
        ...changes,
      }),
    );
  await manifest();
  await verifyPilot(dir);
  for (const change of [
    { offline: false },
    { elapsedMs: 0 },
    { elapsedMs: undefined },
  ]) {
    await manifest({ steps: steps.with(3, { ...steps[3], ...change }) });
    await assert.rejects(verifyPilot(dir), /offline-reopened/);
  }
  for (const name of [
    "notifications.js",
    "pi.js",
    "rex-monitor.js",
    "public/library.js",
  ]) {
    assert.ok(files[name]);
    await manifest({ files: { ...files, [name]: undefined } });
    await assert.rejects(verifyPilot(dir), assert.AssertionError);
  }
  await manifest({ files: { ...files, "store.js": "stale" } });
  await assert.rejects(verifyPilot(dir), /store\.js/);
  await manifest({ steps: steps.slice(1) });
  await assert.rejects(verifyPilot(dir), assert.AssertionError);
  await manifest({ requests: ["unexpected"] });
  await assert.rejects(verifyPilot(dir), assert.AssertionError);
  await manifest();
  await writeFile(join(dir, "newsletter.png"), "altered");
  await assert.rejects(verifyPilot(dir), /newsletter/);
  // Even a matching hash cannot turn an arbitrary file into a capture.
  await manifest({
    steps: steps.map((s) =>
      s.label === "newsletter"
        ? { ...s, sha256: createHash("sha256").update("altered").digest("hex") }
        : s,
    ),
  });
  await assert.rejects(verifyPilot(dir), /Invalid PNG at newsletter/);
});
