import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webCases } from "./screens.js";
test("Web guide follows the settings directory, release version and local instructions", () => {
  const read = (name) =>
    readFileSync(new URL("../" + name, import.meta.url), "utf8");
  const guide = read("GUIDE.md"),
    home = read("README.md");
  const settings = read("public/settings.js").split("const settingsAliases")[0];
  const titles = Array.from(
    settings.matchAll(/^    title: "([^"]+)",/gm),
    (m) => m[1],
  );
  assert.equal(titles.length, 20);
  assert.deepEqual(
    Array.from(guide.matchAll(/^\| ([^|]+) \|/gm), (m) => m[1]).slice(2),
    titles,
  );
  for (const file of [guide, home]) {
    assert.ok(file.includes("VERITAS from Digital Meld"));
    assert.ok(file.includes("[Digital Meld](https://digitalmeld.io)"));
    for (const [, path, anchor] of file.matchAll(
      /\]\(((?:docs\/)?[\w-]+\.md)(?:#([\w-]+))?\)/g,
    )) {
      const content = read(path);
      if (anchor)
        assert.ok(
          content
            .split("\n")
            .filter((s) => s.startsWith("#"))
            .some(
              (line) =>
                line.replace(/^#+ /, "").toLowerCase().replaceAll(" ", "-") ===
                anchor,
            ),
          anchor,
        );
    }
  }
  assert.ok(home.includes(JSON.parse(read("package.json")).version));
  assert.ok(home.includes(Object.keys(webCases).length + " screen fixtures"));
});

test("Launch guide examples import once with the documented title in each format", async () => {
  const { parseIssues, previewIssues, applyIssues } = await import("../public/imports.js");
  const guide = readFileSync(new URL("../GUIDE.md", import.meta.url), "utf8");
  const samples = [...guide.split("### Bring over existing issues")[1].split("## Run a workshop")[0]
    .matchAll(/```(?:csv|json)\n([\s\S]*?)\n```/g)];
  assert.equal(samples.length, 3);
  for (const [i, origin] of ["jira", "linear", "github"].entries()) {
    const board = { projects: ["Launch"], tasks: [] };
    const source = parseIssues(origin, samples[i][1]);
    const tasks = applyIssues(board, 0, source, undefined, "", crypto.randomUUID());
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, ["Update the checkout", "Brief support", "Publish pricing"][i]);
    assert.equal(tasks[0].owner, -1);
    assert.equal(tasks[0].s, 0);
    assert.equal(previewIssues(board, 0, source)[0].duplicate, true);
  }
});
