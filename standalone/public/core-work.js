const priorityNames = ["Urgent", "High", "Normal", "Low"];
function priorityLabel(t) {
  return (t.priority ?? 2) === 2
    ? ""
    : '<small class="' +
        (t.priority === 0 ? "danger" : "muted") +
        '">' +
        priorityNames[t.priority] +
        "</small>";
}
function taskFamily(t) {
  const wait = taskLinks.waitingOn(
    t,
    new Map(db.tasks.map((r) => [r.id, r])),
    db,
  );
  const heading = wait.length
    ? '<div class="note">Waiting on ' +
      wait.map((r) => btn("open:" + r.id, "VK-" + r.id, "", "blue")).join("") +
      "</div>"
    : "";
  const parent = db.tasks.find((r) => r.id === t.parent);
  if (parent)
    return (
      heading +
      (taskLinks.visibleTask(db, parent)
        ? btn(
            "open:" + parent.id,
            "Parent · " + esc(parent.title),
            "ArrowLeft",
            "blue",
          )
        : "Parent archived")
    );
  const children = db.tasks.filter(
    (r) => r.parent === t.id && taskLinks.visibleTask(db, r),
  );
  const add =
    cannotEditBoard() || t.s === 3 || t.bin
      ? ""
      : btn("subtask", "Add subtask", "Plus", "blue");
  return (
    heading +
    (!children.length
      ? (add ? '<div class="wrap subtask-start">' + add + "</div>" : "")
      : '<section><div class="bar"><h2>Subtasks · ' +
        children.filter((r) => r.s === 3).length +
        " of " +
        children.length +
        " done</h2>" +
        add +
        "</div>" +
        children
          .map(
            (r) =>
              '<div class="bar">' +
              btn("open:" + r.id, stage(r.s) + esc(r.title)) +
              "<small>" +
              esc(db.people[r.owner] || "Unassigned") +
              "</small></div>",
          )
          .join("") +
        "</section>")
  );
}
function childForm(t) {
  const trigger = app.querySelector('[data-a="subtask"]');
  if (!trigger || !t || cannotEditBoard() || t.parent != null || t.bin ||
      t.s === 3 || !activeProject(t.p)) return;
  actionRow("subtask", `<form class="stack subtask-editor" data-form="subtask" aria-label="Add subtask">
    <div class="wrap">
      <input name="title" aria-label="Subtask title" placeholder="Subtask title" required maxlength="500">
      <div class="wrap"><button class="primary">Add</button>${btn("closeActions", "Cancel")}</div>
    </div>
    <details class="project-guide"><summary>Owner and due date ${I("ChevronDown")}</summary>
      <div class="wrap">${field("Owner", select("assignee", db.people, newTaskOwner(), "Owner"))}
      ${field("Due date", '<input type="date" name="date">')}</div>
    </details>
  </form>`);
  const form = app.querySelector('[data-form="subtask"]');
  if (!form) return;
  form.parentElement.setAttribute("aria-label", "Add subtask");
  form.elements.assignee.removeAttribute("data-change");
  const input = form.elements.title;
  input.oninput = () => input.setCustomValidity(input.value.trim() ? "" : "Enter a subtask title.");
  input.focus();
}
function addChild(t, data) {
  if (!t || !activeProject(t.p) || !data.title.trim() || cannotEditBoard() || t.parent != null || t.bin || t.s === 3)
    return render();
  db.tasks.unshift({
    id: Math.max(...db.tasks.map((r) => r.id)) + 1,
    parent: t.id,
    p: t.p,
    type: t.type,
    title: data.title.trim(),
    owner: +data.assignee,
    date: data.date,
    desc: "",
    s: 0,
    bin: "",
    checks: [],
    events: [],
    reviewer: -1,
    minutes: 0,
    output: "",
  });
  commit("Subtask created");
  app.querySelector('[data-a="subtask"]')?.focus({preventScroll:true});
}
function editSelected() {
  if (cannotEditBoard() || !bulk) return;
  if (!selected.length) return toast("Select tasks first.");
  const option = (label, name, list) =>
    field(
      label,
      select(name, list, -2, label, '<option value="" selected>Keep current</option>'),
    );
  show(
    "Edit " + selected.length + " selected tasks",
    option("Priority", "priority", priorityNames) +
      option("Owner", "owner", db.people) +
      option("Type", "type", db.types) +
      field("Due date", '<input type="date" name="due">') +
      '<label class="check"><input type="checkbox" name="clear">Clear due dates</label>',
    "bulkEdit",
    "Apply changes",
  );
}
function applyBulk(data) {
  if (cannotEditBoard() || !bulk) return render();
  const rows = db.tasks.filter(
    (t) => selected.includes(t.id) && !t.bin && t.p === p,
  );
  const patch = {};
  for (const key of ["priority", "owner", "type"])
    if (data[key] !== "") patch[key] = +data[key];
  if (data.clear || data.due) patch.date = data.clear ? "" : data.due;
  if (!Object.keys(patch).length || rows.length !== selected.length)
    return render();
  if (rows.some((t) => t.s === 3 && ("owner" in patch || "type" in patch))) {
    render();
    return toast("Reopen completed tasks before changing owner or type.");
  }
  for (const t of rows) {
    if ("owner" in patch || "type" in patch) changeWork(t);
    Object.assign(t, patch);
  }
  bulk = false;
  selected = [];
  commit("Updated " + rows.length + " tasks");
}
let calendarOffset = 0;
function monthCalendar(tasks) {
  const now = new Date(),
    first = new Date(now.getFullYear(), now.getMonth() + calendarOffset, 1);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const byDay = new Map();
  for (const t of tasks) {
    if (!byDay.has(t.date)) byDay.set(t.date, []);
    byDay.get(t.date).push(t);
  }
  let html =
    '<div class="bar"><h2>' +
    first.toLocaleDateString(undefined, { month: "long", year: "numeric" }) +
    '</h2><div class="wrap">' +
    ib("month:-1", "Previous month", "ChevronLeft") +
    btn("month:0", "Today") +
    ib("month:1", "Next month", "ChevronRight") +
    '</div></div><div class="deadline-grid">' +
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
      .map((d) => "<b>" + d + "</b>")
      .join("");
  for (let day = 1; day <= days; day++) {
    const date = homeDate(new Date(first.getFullYear(), first.getMonth(), day));
    const due = byDay.get(date) || [];
    html +=
      "<div " +
      (day === 1 ? 'style="grid-column:' + (first.getDay() + 1) + '"' : "") +
      ' class="' +
      (due.length ? "scheduled" : "") +
      '"><time datetime="' +
      date +
      '" class="' +
      (date === homeDate() ? "blue" : "") +
      '">' +
      day +
      "</time>" +
      due.map((t) => btn("open:" + t.id, stage(t.s) + esc(t.title))).join("") +
      "</div>";
  }
  return (
    html +
    "</div>" +
    (tasks.some((t) => t.date?.startsWith(homeDate(first).slice(0, 7)))
      ? ""
      : empty("No deadlines this month."))
  );
}
