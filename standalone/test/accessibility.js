import { launch, start, signup, synced } from "./support.js";
import { webCases as cases, showWebScreen } from "./screens.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const server = await start(),
  browser = await launch(),
  results = [],
  errors = [];
async function audit(page, width, dark, name, overflow) {
  const { issues, review, followUp } = await page.evaluate(async () => {
    const { violations, incomplete } = await axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    // Check text over solid surfaces where the browser also paints a
    // select chevron, a dashboard ring or the history list.
    const luminance = (color) => {
      if (!/^rgb\(/.test(color))
        throw Error("Expected opaque RGB, got " + color);
      return color.match(/\d+/g).reduce((total, n, i) => {
        const c = Number(n) / 255;
        return (
          total +
          [0.2126, 0.7152, 0.0722][i] *
            (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        );
      }, 0);
    };
    function contrast(el, foreground, target) {
      let surface = el;
      while (getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)")
        surface = surface.parentElement;
      const background = getComputedStyle(surface).backgroundColor;
      const a = luminance(foreground),
        b = luminance(background);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      return { target, foreground, background, ratio, failed: ratio < 4.5 };
    }
    const followUp = incomplete.flatMap((rule) =>
      rule.nodes.map(({ target }) => {
        const el = document.querySelector(target[0]);
        if (
          rule.id === "label-content-name-mismatch" &&
          el.matches("a[aria-label]")
        ) {
          const visible = el.innerText.trim(),
            name = el.getAttribute("aria-label");
          return {
            target,
            visible,
            name,
            failed: !visible || !name.includes(visible),
          };
        }
        if (
          rule.id !== "color-contrast" ||
          !el.matches(
            "select,.ring > strong,.ring > .muted,.chat-modes button,.task-context h2,.task-context button > small,.task-context button > span",
          )
        )
          return { target, manual: true };
        return contrast(el, getComputedStyle(el).color, target);
      }),
    );
    // Axe checks field text but can miss the browser's placeholder color.
    for (const el of document.querySelectorAll("input[placeholder],textarea[placeholder]")) {
      if (!el.placeholder || el.disabled || !el.getClientRects().length) continue;
      const style = getComputedStyle(el, "::placeholder");
      const result = contrast(el, style.color, [el.name || el.id || el.tagName, "::placeholder"]);
      if (style.opacity !== "1") result.manual = true;
      followUp.push(result);
    }
    return {
      followUp,
      review: incomplete.map(({ id, nodes }) => ({
        id,
        targets: nodes.map((n) => n.target),
      })),
      issues: violations.map(({ id, nodes }) => ({
        id,
        nodes: nodes.map(({ target, failureSummary }) => ({
          target,
          failureSummary,
        })),
      })),
    };
  });
  results.push({ width, dark, name, overflow, issues, review, followUp });
  if (issues.length)
    console.log(width, dark, name, issues.map((x) => x.id).join(","));
}
const axeScript = await readFile("node_modules/axe-core/axe.min.js", "utf8");
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.on("pageerror", (e) => errors.push(e.message));
  const gate = await browser.newPage({ reducedMotion: "reduce" });
  gate.on("pageerror", (e) => errors.push(e.message));
  await gate.goto(server.url);
  await gate.waitForSelector(".gate form");
  await gate.evaluate(axeScript);
  for (const width of [320, 1440]) {
    await gate.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      for (const mode of ["setup", "login", "join", "recover"]) {
        const overflow = await gate.evaluate(
          ({ dark, mode }) => {
            document.body.classList.toggle("dark", dark);
            credentials(mode);
            return document.documentElement.scrollWidth - innerWidth;
          },
          { mode, dark },
        );
        await audit(gate, width, dark, mode, overflow);
      }
    }
  }
  await gate.close();
  await signup(page, server.url);
  const empty = await page.evaluate(() => structuredClone(db));
  await page.evaluate(() => loadDemo(1));
  await synced(page);
  const data = await page.evaluate(() => structuredClone(db));
  await page.evaluate(axeScript);
  for (const width of [320, 390, 640, 768, 1040, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      for (const name of Object.keys(cases)) {
        const overflow = await showWebScreen(
          page,
          name,
          name === "welcome" ? empty : data,
          dark,
        );
        await audit(page, width, dark, name, overflow);
      }
      console.log(results.length, "audits");
    }
  }
} finally {
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/accessibility.json",
    JSON.stringify({ results, errors }, null, 2),
  );
  await browser.close();
  await server.close();
}
if (
  errors.length ||
  results.some(
    (x) =>
      x.overflow > 0 ||
      x.issues.length ||
      x.followUp.some((f) => f.failed || f.manual),
  )
)
  process.exitCode = 1;
