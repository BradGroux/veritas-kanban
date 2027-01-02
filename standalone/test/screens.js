export const cases = {
  editProject: ["project", 0, "options", "rename"],
  selection: ["project", 1, "bulk"],
  saveView: ["project", 0, "saveview"],
  taskActions: ["project", 0, "open:1", "more"],
  block: ["project", 0, "open:1", "block"],
  output: ["project", 0, "open:1", "output"],
  check: ["project", 0, "open:1", "step"],
  requestChanges: ["project", 0, "open:1", "revise"],
  properties: ["project", 0, "open:1", "props"],
  welcome: ["project", 0],
  board: ["project", 0],
  list: ["project", 1],
  backlog: ["project", 2],
  archive: ["project", 3],
  dashboard: ["project", 4],
  options: ["project", 0, "options"],
  rail: ["project", 0, "sidebar"],
  newProject: ["project", 0, "project"],
  newTask: ["project", 0, "new"],
  search: ["project", 0, "search"],
  demo: ["project", 0, "demos"],
  task: ["project", 0, "open:1"],
  editTask: ["project", 0, "open:1", "edit"],
  chat: ["project", 0, "go:chat"],
  history: ["project", 0, "go:chat", "history"],
  mini: ["project", 0, "go:chat", "chatMini"],
  template: ["library", 0, "template"],
  editTemplate: ["library", 0, "template:0"],
  newSop: ["library", 1, "sop"],
  business: ["library", 1, "readSop:0"],
  agentic: ["library", 1, "readSop:2"],
  editSop: ["library", 1, "sop:2"],
  addAction: ["library", 2, "addAction"],
  editType: ["settings", 1, "type:0"],
  addType: ["settings", 1, "type"],
  projectArchive: ["archive", 0],
};
for (const [page, count] of Object.entries({
  settings: 8,
  inbox: 3,
  mine: 3,
  library: 3,
  reports: 3,
}))
  for (let i = 0; i < count; i++) cases[page + i] = [page, i];

export const webCases = {
  skills: ["library", 3],
  skillMenu: ["library", 3],
  auditLog: ["settings", 7],
  references: ["library", 4],
  skillEditor: ["library", 3, "editSkill:example"],
  referenceEditor: ["library", 4, "editReference"],
  actionEditor: ["library", 2, "addAction:0"],
  sopSource: ["library", 1, "newSop"],
  sopBusinessReview: ["library", 1, "sop:0", "reviewSop"],
  sopAgentReview: ["library", 1, "sop:2", "reviewSop"],
  piSettings: ["settings", 0, "directory:agents"],
  trends: ["reports", 3],
  squadChat: ["project", 0, "go:squad"],
  settingsSchedules: ["settings", 0, "directory:scheduler", "scheduleForm"],
  editTitleAndDescription: ["project", 0, "open:1", "more"],
  groupedSearch: ["project", 0, "search", "groupResults"],
  settingsDiagnostics: ["settings", 0, "directory:diagnostics", "diagnostics"],
  settingsDirectory: ["settings", 0, "directory"],
  settingsMembers: ["settings", 0, "directory:multi-user"],
  settingsMaintenance: ["settings", 0, "directory:maintenance"],
  ...cases,
  ...Object.fromEntries(
    ["Results", "History", "Run", "Handoff", "Git", "Overview"].map(
      (section) => [
        "drawer" + section,
        ["project", 0, "open:1", "section:" + section],
      ],
    ),
  ),
  drawerMore: ["project", 0, "open:1", "taskSections"],
  editDescription: ["project", 0, "open:1", "edit:description"],
  addDeliverable: ["project", 0, "open:1", "section:Results", "requirement"],
  editHandoff: ["project", 0, "open:1", "section:Handoff", "handoff"],
  addSubtask: ["project", 0, "open:1", "subtask"],
  editCheck: ["project", 0, "open:1", "editCheck:0"],
  listDetail: ["project", 1, "open:1"],
  compact: ["project", 0, "compactFixture"],
  projectPicker: ["project", 0, "projects", "expandGuide"],
  guideFields: ["project", 0, "project", "expandGuide"],
};
export const showScreen = ({ steps, fixture, dark }) => {
  document.querySelector("dialog.project-picker")?.remove();
  document.querySelector("dialog.sop-source")?.remove();
  closeChat();
  // Each screen starts from a fresh session, including the selected channel.
  if (typeof squadOpen !== "undefined") squadOpen = roomOpen = false;
  screens.length = 0;
  db = fixture;
  db.dark = dark;
  db.collapsed = false;
  p = db.projects.length - 1;
  id = 1;
  channel = 0;
  props = false;
  // A decision is only available for work awaiting review.
  if (steps.includes("revise")) db.tasks.find((t) => t.id === id).s = 2;
  if (steps.includes("projects")) {
    db.pins = [{ p, id: 1 }];
    (db.projectInfo ??= [])[p] = {
      manager: -1,
      landing: 0,
      guide: "Confirm the export format.",
      repository: "studio/export",
      environment: "Local",
    };
  }
  reportProject = -1;
  go(steps[0], steps[1]);
  for (const a of steps.slice(2)) {
    if (a === "reviewSop") {
      document.querySelector(".screen form").requestSubmit();
      if (!document.querySelector("dialog.sop-save[open]"))
        throw Error("The SOP save decision did not open.");
    } else if (a === "groupResults") {
      document.querySelector("[name=query]").value = "project";
      search("project");
    } else if (a === "diagnostics")
      document.querySelector(".diagnostic-panel").open = true;
    else if (a === "scheduleForm")
      document.querySelector(".schedule-editor").open = true;
    else if (a === "history") document.querySelector('button[aria-label="Chat history"]').click();
    else if (a === "expandGuide")
      document.querySelector(
        "dialog .project-guide, form .project-guide",
      ).open = true;
    else if (a === "compactFixture") {
      (db.projectViews ??= {})[p] = { compact: true };
      render();
    } else action(a);
  }
  document.activeElement?.blur();
  scrollTo(0, 0);
  return document.documentElement.scrollWidth - innerWidth;
};

// Exercise overlays through their keyboard triggers and measure after async content arrives.
export async function showWebScreen(page, name, fixture, dark) {
  const overflow = await page.evaluate(showScreen, {
    steps: webCases[name],
    fixture,
    dark,
  });
  if (name === "editTitleAndDescription") {
    await page.locator('[data-a="edit:both"]').press("Enter");
    await page.locator("[data-form=edit] [name=title]").waitFor();
    await page.locator("[data-form=edit] textarea").waitFor();
  } else if (name === "skillMenu") {
    await page.locator('[aria-controls="skill-options"]').press("Enter");
    await page.locator("#skill-options:not([hidden]) button:focus").waitFor();
  } else if (name === "auditLog") {
    await page.locator("vk-audit-log summary").press("Enter");
    await page.locator("vk-audit-log li").first().waitFor();
  } else return overflow;
  return page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
}
