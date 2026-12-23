import { cases, showScreen } from "./screens.js";
import { launch, start, signup, synced } from "./support.js";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";
const server = await start(),
  browser = await launch(),
  report = [],
  errors = [];
const changes = new Set([
  "mine0",
  "mine1",
  "mine2", // Owner-scoped Reports shortcut.
  "reports0",
  "reports1",
  "reports2", // Dated Trends tab.
  "board",
  "list", // Sort controls, task status and next action.
  "selection",
  "options", // Density control and board preview.
  "mini", // Board underneath minimized Chat.
  "rail", // Next action and mobile stages.
  "editProject", // Optional project guide.
  "newProject",
  "library0", "library1", "library2", // Skills and References tabs.
  "addAction", // Action inputs, outcomes and safeguards.
  "newTask", // Inline checklist builder and task properties.
  "task", // Filtered task context, checklist editing and section controls.
  "properties",
  "taskActions", // Link task is available when another task can be selected.
  "chat",
  "history",
  "inbox2", // Chronological journal and actor filter.
  "settings5", // Help includes Trends and additional keyboard shortcuts.
  "settings0", // System appearance follows the device.
  "settings3",
  "settings4",
  "settings7",
]);
const routes = {
  project: ["Board", "List", "Backlog", "Archive", "Dashboard"],
  settings: [
    "Personal",
    "Task types",
    "People",
    "Automation",
    "System",
    "Help",
    "About",
    "Access",
  ],
  reports: ["Overview", "Decisions", "Time"],
  mine: ["Assigned to me", "Review requests", "Completed"],
  library: ["Tasks", "SOPs", "Actions"],
  inbox: ["Notifications", "Discussions", "Activity"],
  archive: ["Archived projects"],
};
// The original design predates Calendar and version history. Project only
// those controls onto the in-memory reference, keeping full RGB comparison.
function referenceControls(key) {
  if (["archive", "backlog", "dashboard"].includes(key)) {
    const tabs = document.querySelector(".tabs");
    if (!tabs.querySelector('[data-a="tab:6"]')) {
      tabs.querySelector('[data-a="tab:1"]').insertAdjacentHTML(
        "afterend",
        '<button type="button" data-a="tab:6">Calendar</button>',
      );
    }
  } else if (key === "settings6" && !document.querySelector(".about [data-history]")) {
    document.querySelector(".about .creator").insertAdjacentHTML(
      "beforebegin",
      '<details class="stack" data-history><summary>Version 7.0.0 · Release history</summary></details>',
    );
  }
}
const reviewNotes = {
  archive: "Reference includes the Calendar tab.",
  backlog: "Reference includes the Calendar tab.",
  dashboard: "Reference includes the Calendar tab.",
  settings6: "Reference includes the collapsed version history.",
  newSop: "Check the blank form and Save SOP action.",
  editSop: "Check the version, fields and Save SOP action.",
  library1: "Check the New SOP action and procedure list.",
};
try {
  const web = await browser.newPage(),
    ref = await browser.newPage();
  for (const page of [web, ref])
    page.on("pageerror", (e) => errors.push(e.message));
  await signup(web, server.url);
  await ref.goto(pathToFileURL("../vk-redesign/Veritas.html").href);
  await mkdir("artifacts", { recursive: true });
  const empty = await web.evaluate(() => structuredClone(db));
  await web.evaluate(() => loadDemo(1));
  await synced(web);
  const data = await web.evaluate(() => structuredClone(db));
  for (const width of (process.env.WIDTHS || "390,1710")
    .split(",")
    .map(Number)) {
    for (const page of [web, ref])
      await page.setViewportSize({ width, height: 940 });
    for (const dark of [false, true]) {
      const mode = dark ? "dark" : "light";
      for (const [key, steps] of Object.entries(cases)) {
        const name = width + "-" + mode + "-" + key;
        const shots = await Promise.all(
          [web, ref].map(async (page, index) => {
            const overflow = await page.evaluate(showScreen, {
              steps,
              fixture: key === "welcome" ? empty : data,
              dark,
            });
            if (index === 1 && ["archive", "backlog", "dashboard", "settings6"].includes(key)) {
              await page.screenshot({
                path: "artifacts/" + name + "-original.png",
                animations: "disabled",
                caret: "hide",
                fullPage: true,
              });
              await page.evaluate(referenceControls, key);
            }
            if (overflow > 0) errors.push([name, index, overflow]);
            // Wait for sticky headers and resized layers to repaint before capture.
            await page.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() =>
                    requestAnimationFrame(() => resolve()),
                  ),
                ),
            );
            return page.screenshot({
              animations: "disabled",
              caret: "hide",
              fullPage: true,
            });
          }),
        );
        const [left, right] = shots.map((v) => PNG.sync.read(v));
        let pixels = 0;
        for (let y = 0; y < Math.max(left.height, right.height); y++)
          for (let x = 0; x < left.width; x++) {
            const i = (y * left.width + x) * 4;
            if (
              left.data[i] !== right.data[i] ||
              left.data[i + 1] !== right.data[i + 1] ||
              left.data[i + 2] !== right.data[i + 2]
            )
              pixels++;
          }
        if (!changes.has(key) && pixels > left.width * left.height * 0.0005)
          errors.push([name, "pixel mismatch", pixels]);
        const [area, tab, ...operations] = steps;
        const screen = routes[area]?.[tab];
        if (!screen) throw Error("Missing gallery route for " + key);
        report.push({
          route: [area, screen, ...operations].join(" → "),
          review: reviewNotes[key] || "",
          failed: errors.some((e) => Array.isArray(e) && e[0] === name),
          name,
          pixels,
          functionalDifference: changes.has(key),
          height: left.height,
          referenceHeight: right.height,
        });
        await writeFile("artifacts/" + name + ".png", shots[0]);
        if (pixels)
          await writeFile("artifacts/" + name + "-prototype.png", shots[1]);
        else await rm("artifacts/" + name + "-prototype.png", { force: true });
      }
      console.log(width, mode, report.length, "comparisons");
    }
  }
} finally {
  await writeFile(
    "artifacts/visual.json",
    JSON.stringify({ report, errors }, null, 2),
  );
  await writeFile("artifacts/index.html", gallery(report));
  console.log(
    "Exact matches",
    report.filter((r) => !r.pixels).length,
    "of",
    report.length,
    "errors",
    errors.slice(0, 6),
  );
  if (errors.length) process.exitCode = 1;
  await browser.close();
  await server.close();
}
function gallery(report) {
  return `<!doctype html><meta charset=utf-8><title>Veritas 7 · Visual review</title>
 <style>body{margin:0;background:#181a20;color:#edf0f8;font:14px system-ui}header{padding:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;position:sticky;top:0;background:#20222a}select,button{padding:7px;border-radius:6px;color:inherit;background:#303440;border:1px solid #515766}img{display:block;max-width:100%;margin:auto}</style>
 <header><b>VERITAS 7</b><select aria-label="Screen"></select><select aria-label="Width"></select><select aria-label="Theme"></select><button>Show prototype</button><button id="next">Next failure</button><span role="status"></span></header><p style="margin:16px"></p><img alt="Screen comparison">
 <script>const rows=${JSON.stringify(report)}, fields=[...document.querySelectorAll("select")],button=document.querySelector("button");
 let ref=false;
 function draw(){
 const [key,width,theme]=fields.map(f=>f.value),name=width+"-"+theme+"-"+key,r=rows.find(r=>r.name===name);
 document.querySelector("img").src=name+(ref&&r.pixels?"-prototype":"")+".png";
 document.querySelector("span").textContent=(ref?"Prototype":"Web")+" · "+(r.pixels?r.pixels+" pixels differ":"Exact match")+(r.failed?" · Failed":r.functionalDifference?" · Live feature":r.pixels?" · Within tolerance":"");
 document.querySelector("p").textContent=r.route+(r.review?" · "+r.review:"");
 button.textContent=ref?"Show web":"Show prototype"}
 fields.forEach((f,i)=>{for(const v of new Set(rows.map(r=>r.name.split("-")[[2,0,1][i]])))f.add(new Option(v,v));f.onchange=draw});
 const next=document.querySelector("#next");
 next.disabled=!rows.some(r=>r.failed);
 next.onclick=()=>{
 const i=rows.findIndex(r=>r.name===[fields[1].value,fields[2].value,fields[0].value].join("-"));
 const [width,theme,key]=rows.slice(i+1).concat(rows.slice(0,i+1)).find(r=>r.failed).name.split("-");
 fields[0].value=key;fields[1].value=width;fields[2].value=theme;ref=false;draw()};
 fields[0].value="board";fields[1].selectedIndex=fields[1].length-1;button.onclick=()=>{ref=!ref;draw()};draw()</script>`;
}
