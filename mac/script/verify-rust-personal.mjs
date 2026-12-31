// Verify the embedded core under the two channel flags with disposable,
// ad hoc development copies. Installed Developer ID and TestFlight checks
// stay in the existing signed-artifact rehearsals.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mac = fileURLToPath(new URL("../", import.meta.url));
const original = resolve(process.argv[2] ?? join(mac, "dist", "VERITAS.app"));
const arch = process.argv[3];
assert.ok(arch === undefined || arch === "arm64" || arch === "x86_64");
const executable = "Contents/MacOS/VeritasMac";
const plist = "Contents/Info.plist";
const channels = ["direct", "store"];
const scratch = mkdtempSync(join(tmpdir(), "veritas-rust-personal-"));

function tool(path, args, options = {}) {
  return execFileSync(path, args, { encoding: "utf8", timeout: 20_000, ...options });
}

function digest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function slices(path) {
  return tool("/usr/bin/dwarfdump", ["--uuid", path]).split("\n")
    .map((line) => line.match(/^UUID: [0-9A-F-]+ \([a-z0-9_]+\)/)?.[0])
    .filter(Boolean).sort();
}

try {
  const source = join(original, executable);
  const sourceDigest = digest(source);
  assert.deepEqual(readdirSync(dirname(source)), ["VeritasMac"]);
  const sourceSignature = spawnSync("/usr/bin/codesign", ["-dv", original], { encoding: "utf8", timeout: 10_000 });
  assert.equal(sourceSignature.status, 0);
  assert.match(sourceSignature.stderr, /^Signature=adhoc$/m);
  tool("/usr/bin/codesign", ["--verify", "--strict", original]);
  const version = JSON.parse(tool("/usr/bin/plutil", ["-convert", "json", "-o", "-", join(original, plist)]));
  assert.equal(version.CFBundleIdentifier, "io.digitalmeld.veritas.mac");
  assert.equal(version.VeritasSourceRevision, undefined, "Use the local --build product");
  const sourceSlices = slices(source);
  assert.ok(sourceSlices.length);
  if (arch) assert.ok(sourceSlices.some((slice) => slice.endsWith("(" + arch + ")")));
  for (const channel of channels) {
    const folder = join(scratch, channel);
    const candidate = join(folder, "VERITAS.app");
    const home = join(folder, "home");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    tool("/usr/bin/ditto", [original, candidate]);
    const application = join(candidate, executable);
    assert.equal(digest(application), sourceDigest);
    tool("/usr/bin/plutil", [
      Object.hasOwn(version, "VeritasChannel") ? "-replace" : "-insert",
      "VeritasChannel", "-string", channel, join(candidate, plist),
    ]);
    tool("/usr/bin/codesign", [
      "--sign", "-", "--options", "runtime", "--force", "--entitlements",
      join(mac, "Veritas.entitlements"), candidate,
    ]);
    tool("/usr/bin/codesign", ["--verify", "--strict", candidate]);
    assert.deepEqual(slices(application), sourceSlices);
    const command = arch ? "/usr/bin/arch" : application;
    const args = arch ? ["-" + arch, application, "--verify"] : ["--verify"];
    const output = tool(command, args, {
      env: { PATH: "/usr/bin:/bin", HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home },
      timeout: 90_000,
      killSignal: "SIGKILL",
    });
    for (const expected of [
      "Embedded Rust checked the Personal Board task save.",
      "Offline personal board, save and reload passed.",
      "Legacy task link opened Results in the selected workspace.",
      "Personal erase and isolation of other website data passed.",
    ]) {
      assert.ok(output.includes(expected), channel + " did not report " + expected);
    }
    console.log("Verified an isolated " + channel + " development channel with the same Rust-linked executable.");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
