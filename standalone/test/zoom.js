import { chromium } from "playwright";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { start, signup, synced } from "./support.js";
import { webCases as cases, showWebScreen } from "./screens.js";

const profile = await mkdtemp(join(tmpdir(), "vk-zoom-"));
const server = await start();
let browser;
const results = [],
  errors = [];
try {
  await mkdir(join(profile, "Default"));
  // Use browser zoom in a temporary profile and verify actual layout scale.
  const zoom = Math.log(2) / Math.log(1.2);
  await writeFile(
    join(profile, "Default", "Preferences"),
    JSON.stringify({ partition: { default_zoom_level: { x: zoom } } }),
  );
  browser = await chromium.launchPersistentContext(profile, {
    channel: process.env.TEST_BROWSER || "chrome",
    viewport: { width: 1440, height: 960 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const page = browser.pages()[0];
  page.on("pageerror", (e) => errors.push(e.message));
  await signup(page, server.url);
  const empty = await page.evaluate(() => structuredClone(db));
  await page.evaluate(() => loadDemo(1));
  await synced(page);
  const data = await page.evaluate(() => structuredClone(db));
  for (const width of [320, 390, 640, 768, 1040, 1440]) {
    await page.setViewportSize({ width: width * 2, height: 960 });
    const scale = await page.evaluate(() => [
      innerWidth,
      innerHeight,
      devicePixelRatio,
      visualViewport.scale,
    ]);
    assert.deepEqual(scale, [width, 480, 2, 1]);
    await showWebScreen(page, "list", data, false);
    const row = page.locator(".task-row[data-a]").first();
    const id = await row.getAttribute("data-a");
    await row.tap();
    await page.waitForSelector("button.back");
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.tap("button.back");
    await page.waitForSelector(`.task-row[data-a="${id}"]:focus`);
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    for (const dark of [false, true]) {
      for (const name of Object.keys(cases)) {
        const overflow = await showWebScreen(
          page,
          name,
          name === "welcome" ? empty : data,
          dark,
        );
        const edgeHighlights = await page.evaluate(() => {
          const matches = [];
          for (const el of document.querySelectorAll("body *")) {
            if (!el.checkVisibility()) continue;
            const style = getComputedStyle(el);
            const left = parseFloat(style.borderLeftWidth);
            const right = parseFloat(style.borderRightWidth);
            const stripe =
              left > right &&
              (left > 1 || !el.matches(".props,.charts section"));
            const inset =
              /[1-9]\d*(?:\.\d+)?px 0px 0px 0px inset/.test(style.boxShadow) &&
              !style.boxShadow.includes(") -");
            // Check every side of icon tiles, including upward bottom shadows.
            const iconEdge =
              el.matches("svg, .icon, .project-symbol") &&
              (left !== right ||
                style.borderTopWidth !== style.borderBottomWidth ||
                style.boxShadow.includes("inset"));
            if (stripe || inset || iconEdge) matches.push(el.outerHTML.slice(0, 100));
          }
          return matches;
        });
        assert.deepEqual(
          edgeHighlights,
          [],
          name + " has edge highlighting",
        );
        // Screen setup can use the mouse. Restore keyboard modality without
        // moving focus or dismissing an open menu.
        await page.keyboard.press("Shift");
        const focusIssues = await page.evaluate(() => {
          const issues = [];
          if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
            issues.push("Motion preference missing");
          const initial = document.activeElement;
          const root = document.querySelector(":modal") || document;
          for (const el of root.querySelectorAll(
            "button,input,select,textarea,a[href],summary,[tabindex='0']",
          )) {
            if (
              !el.checkVisibility() ||
              el.matches(":disabled") ||
              el.closest("[inert]") ||
              el.tabIndex < 0
            )
              continue;
            el.focus({ preventScroll: true });
            const css = getComputedStyle(el);
            if (
              document.activeElement !== el ||
              !el.matches(":focus-visible") ||
              !parseFloat(css.outlineWidth) ||
              css.outlineStyle === "none" ||
              el.getAnimations().length
            )
              issues.push([
                document.activeElement === el,
                el.matches(":focus-visible"),
                css.outlineStyle,
                el.outerHTML.slice(0, 70),
              ]);
          }
          initial.focus({ preventScroll: true });
          return issues;
        });
        assert.deepEqual(focusIssues, [], name);
        const clipped = await page.evaluate(() => {
          const lost = [];
          for (const el of document.querySelectorAll(
            "button,input,select,textarea,a[href],[tabindex='0']",
          )) {
            if (!el.checkVisibility() || el.disabled || el.closest("[inert]"))
              continue;
            const rect = el.getBoundingClientRect();
            if (!rect.width || !rect.height) continue;
            let x = rect.left + rect.width / 2,
              y = rect.top + rect.height / 2;
            for (
              let parent = el.parentElement;
              parent && parent !== document.documentElement;
              parent = parent.parentElement
            ) {
              const style = getComputedStyle(parent);
              const box = parent.getBoundingClientRect();
              if (
                ((style.overflowX === "hidden" || style.overflowX === "clip") &&
                  (x < box.left || x > box.right)) ||
                ((style.overflowY === "hidden" || style.overflowY === "clip") &&
                  (y < box.top || y > box.bottom))
              ) {
                lost.push([
                  el.dataset.a || el.name || el.className,
                  parent.className,
                ]);
                break;
              }
            }
          }
          return lost;
        });
        results.push({
          width,
          dark,
          name,
          scale,
          overflow,
          clipped,
          focusIssues,
          edgeHighlights,
        });
        if (name === "skillMenu") {
          const menu = page.locator("#skill-options");
          const box = await menu.boundingBox();
          assert.ok(
            box.x >= 0 &&
              box.x + box.width <= width &&
              box.y >= 0 &&
              box.y + box.height <= scale[1],
          );
          await menu.getByText("Start with an example").click({ trial: true });
          await page.keyboard.press("Escape");
          await page.locator('[popovertarget="skill-options"]:focus').waitFor();
        }
        if (name === "auditLog") {
          const log = page.locator("vk-audit-log");
          for (const control of [
            "select[name=category]",
            "select[name=actor]",
            "button:first-of-type",
          ])
            await log.locator(control).first().click({ trial: true });
        }
        if (name === "settings0") {
          const toggle = page.getByRole("switch", {
            name: "Use system appearance",
          });
          await toggle.click({ trial: true });
          if (width <= 1000) {
            const menu = page.locator("header [data-a=menu]").first();
            await menu.press("Enter");
            await page.locator("aside .brand-toggle:focus").waitFor();
            await page
              .locator('aside [data-a="go:settings"]')
              .click({ trial: true });
            await page.keyboard.press("Escape");
            assert.ok(
              await menu.evaluate((el) => document.activeElement === el),
            );
          }
          await page.locator(".chat-launch").press("Enter");
          await page.locator(".chat-panel textarea").fill("Draft at 200%");
          assert.equal(
            await page.locator("#app").evaluate((el) => el.inert),
            width <= 550,
          );
          await page.keyboard.press("Escape");
          assert.ok(
            await page
              .locator(".chat-launch")
              .evaluate((el) => document.activeElement === el),
          );
          await page.locator("[data-a=chatResume]").click();
          assert.equal(
            await page.inputValue(".chat-panel textarea"),
            "Draft at 200%",
          );
          if (width <= 550) {
            await page.keyboard.press("Control+k");
            await page.waitForSelector("[name=query]:focus");
            await page.keyboard.press("Escape");
            await page.locator("[data-a=chatResume]").click();
          }
          await page.click("[data-a=chatClose]");
        }
        if (name === "task") {
          await page.locator("button.back").click({ trial: true });
          assert.match(
            await page.locator("button.back").getAttribute("aria-label"),
            /^Back to ./,
          );
          await page.locator("[data-a=more]").click({ trial: true });
        }
      }
    }
    console.log(width, results.length);
  }
} finally {
  await browser?.close();
  await server.close();
  await rm(profile, { recursive: true, force: true });
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/zoom.json",
    JSON.stringify({ results, errors }, null, 2),
  );
}
if (errors.length || results.some((x) => x.overflow > 0 || x.clipped.length))
  process.exitCode = 1;
