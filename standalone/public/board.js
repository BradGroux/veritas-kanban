function teamBoard() {
  return db.accounts.length > 1;
}
function memberLabel(slot) {
  const account = db.accounts[slot];
  if (!account) return "Unassigned";
  if (account.role === "removed") return "Former member";
  if (slot === me) return "You";
  return account.username &&
    db.people.filter((n) => n === account.name).length > 1
    ? account.name + " (@" + account.username + ")"
    : account.name;
}
function teamStatus(t) {
  if (!teamBoard()) return "";
  if (t.s === 3) return t.decision === "Approved" ? "Approved" : "Completed";
  if (t.block) return cannotEditBoard() ? "Blocked" : "Blocked · " + t.block;
  if (t.s === 2) {
    if (t.reviewer < 0) return "Awaiting review";
    if (!assignments.eligible(db.accounts[t.reviewer], "reviewer"))
      return "Needs a reviewer";
    if (t.reviewer === me && !t.bin && !db.archived?.includes(t.p))
      return "Needs your review";
    return "Waiting for " + memberLabel(t.reviewer) + " to review";
  }
  if (t.decision === "Changes requested") return "Changes requested";
  if (t.owner >= 0 && !assignments.eligible(db.accounts[t.owner], "owner"))
    return "Needs an owner";
  if (
    t.reviewer >= 0 &&
    !assignments.eligible(db.accounts[t.reviewer], "reviewer")
  )
    return "Needs a reviewer";
  if (cannotEditBoard()) return stages[t.s];
  return "";
}
function holderLabel(holder) {
  if (!holder?.session) return "";
  return holder.agent + " · " + holder.state + " · Session " + holder.session;
}
function taskHolderText(id, inRun) {
  const hold = checklistHold(id);
  if (hold) return inRun ? "" : checklistLabel(hold);
  return holderLabel(session.holders?.[id]);
}
function refreshHolderLabels() {
  for (const el of document.querySelectorAll("[data-holder]")) {
    el.textContent = taskHolderText(el.dataset.holder, el.hasAttribute("data-run-holder"));
    el.hidden = !el.textContent;
  }
}
function holderLine(t, inRun = false) {
  if (!session.holders && !session.checklistHolds) return "";
  const text = taskHolderText(t.id, inRun);
  return (
    '<small class="task-holder" data-holder="' +
    t.id +
    '" ' +
    (inRun ? "data-run-holder " : "") +
    (text ? "" : "hidden") +
    ">" +
    esc(text) +
    "</small>"
  );
}
function updateHolders(holders) {
  const previous = session.holders;
  session.holders = holders;
  const panel = document.querySelector("vk-attempts");
  if (
    panel &&
    JSON.stringify(previous?.[panel.taskId]) !==
      JSON.stringify(holders[panel.taskId])
  ) {
    const preview = document.querySelector("[data-preview]");
    if (preview) preview.innerHTML = runPreview(task());
    panel.load();
  }
  document.querySelector("vk-transfer")?.draw();
  for (const c of db.chats || []) {
    const next = holders[c.task];
    if (
      !c.pending ||
      !next?.mine ||
      previous?.[c.task]?.session === next.session ||
      !next.transfers?.some((r) => r.successor === next.session)
    )
      continue;
    if (pendingTurns.get(c.id)?.status === "unavailable") watchTurn(c);
  }
  refreshHolderLabels();
}
function sessionBusy(t) {
  return ["Working", "Waiting", "Queued"].includes(
    session.holders?.[t.id]?.state,
  );
}
function preventActiveMove() {
  toast(
    "Finish or cancel the agent session before moving or archiving this task.",
  );
}
function taskResponsibilities(t, location) {
  if (!teamBoard()) return "";
  const roles = [];
  if (
    location !== "list" &&
    (location !== "card" || db.boardDefaults?.owner !== false)
  )
    roles.push("Owner · " + memberLabel(t.owner));
  if (t.executor) roles.push("Agent · " + t.executor);
  if (
    t.reviewer >= 0 &&
    assignments.eligible(db.accounts[t.reviewer], "reviewer") &&
    (t.s !== 2 || t.block || location === "drawer")
  )
    roles.push("Reviewer · " + memberLabel(t.reviewer));
  if (t.watchers?.includes(db.accounts[me].id)) roles.push("Watching");
  if (!roles.length) return "";
  return (
    '<small class="responsibilities">' +
    roles.map((r) => "<span>" + esc(r) + "</span>").join("") +
    "</small>"
  );
}
// Cards and list rows use the same ordered checklist and blocker precedence.
function nextAction(t) {
  const status = teamStatus(t);
  if (status) return status;
  if (t.s === 3) return "Completed";
  if (t.block) return t.block;
  return (
    t.checks.find(([, checked]) => !checked)?.[0] ||
    (t.checks.length ? "Ready for review" : db.types[t.type])
  );
}
function dueLabel(t) {
  if (!t.date) return "";
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const due = new Date(t.date + "T12:00");
  const overdue = taskOverdue(t, homeDate(today));
  const label =
    +today === +due
      ? "Today"
      : date(t) +
        (today.getFullYear() === due.getFullYear()
          ? ""
          : ", " + due.getFullYear());
  return `<time datetime="${esc(t.date)}" class="row${overdue ? " danger" : ""}" title="${overdue ? "Overdue · " : ""}${esc(t.date)}">${I("CalendarDays")}${overdue ? "Overdue · " : ""}${label}</time>`;
}
function boardCard(t) {
  const blocked = t.s !== 3 && t.block;
  const type = blocked ? '<span class="danger">Blocked</span>' : tag(t);
  const next =
    teamStatus(t) || blocked || t.checks.length || t.s === 3 || compactCards()
      ? `<span class="next-step ${blocked ? "danger" : "muted"}">${blocked && compactCards() && !teamBoard() ? "Blocked · " : ""}${esc(nextAction(t))}</span>`
      : "";
  return `<button type="button" draggable="${!cannotEditBoard()}" data-a="open:${t.id}" class="card" ${cannotEditBoard() ? "" : 'aria-keyshortcuts="F2 [ ] D Alt+ArrowLeft Alt+ArrowRight"'}><span class="bar">${type}<small>VK-${t.id}</small></span><strong>${esc(t.title)}</strong>${priorityLabel(t)}${next}${taskResponsibilities(t, "card")}${holderLine(t)}${meta(t, db.boardDefaults)}</button>`;
}
// Each project keeps its sideways position while the board is drawn again.
const boardLeft = new Map();
const boardSize = new ResizeObserver(() => boardColumns());
function boardColumns(restore) {
  const board = app.querySelector(".board");
  if (!board) return;
  if (restore) {
    boardSize.disconnect();
    boardSize.observe(board);
    board.scrollLeft = boardLeft.get(p) ?? 0;
  }
  const more = app.querySelector(".board-more");
  const box = board.getBoundingClientRect();
  const out = [[], []];
  if (board.scrollWidth > board.clientWidth + 1)
    for (const column of board.querySelectorAll(".column")) {
      const at = column.getBoundingClientRect();
      const name = stages[column.dataset.stage];
      if (at.left < box.left - 8) out[0].push(name);
      else if (at.right > box.right + 8) out[1].push(name);
    }
  more.hidden = !out.flat().length;
  more.querySelectorAll("button").forEach((button, i) => {
    button.hidden = !out[i].length;
    const names = out[i].join(", ");
    button.setAttribute("aria-label", "Show " + names);
    button.innerHTML = i ? esc(names) + I("ChevronRight") : I("ChevronLeft") + esc(names);
  });
}
document.addEventListener("scroll", ({ target }) => {
  if (!target.matches?.(".board")) return;
  boardLeft.set(p, target.scrollLeft);
  boardColumns();
}, { capture: true, passive: true });
function scrollBoard(direction) {
  const board = app.querySelector(".board");
  board?.scrollBy({
    left: direction * board.clientWidth * 0.75,
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
  });
}
function stageColumns(ts) {
  const pref = projectPrefs(),
    chosen = pref.stage ?? -1;
  const groups = stages.map((_, i) => ts.filter((t) => t.s === i));
  const controls = ["All", ...stages]
    .map(
      (name, i) =>
        `<button type="button" data-a="column:${i - 1}" aria-pressed="${chosen === i - 1}">${name} <small>${i ? groups[i - 1].length : ts.length}</small></button>`,
    )
    .join("");
  const columns = groups
    .map(
      (tasks, i) =>
        `<div class="column" data-stage="${i}" ${chosen >= 0 && chosen !== i ? "data-skipped" : ""}><div class="row colhead">${stage(i)}<b>${stages[i]}</b><span class="count">${tasks.length}</span><span class="grow"></span>${ib("quickAdd:" + i, "Add to " + stages[i], "Plus")}</div>${quickAddField(i)}${tasks.map(boardCard).join("")}</div>`,
    )
    .join("");
  const message = ts.length
    ? ""
    : filter > 0 || projectPrefs().tasks
      ? `<div class="wrap">No tasks match these filters.${btn("clearOwner", "Clear filter", "", "blue")}</div>`
      : empty("No tasks on this board yet.");
  return `${message}<nav class="stage-picker" aria-label="Show stage">${controls}</nav><nav class="board-more" aria-label="More columns" hidden><button type="button" data-a="boardScroll:-1"></button><button type="button" data-a="boardScroll:1"></button></nav><div class="board${compactCards() ? " compact" : ""}">${columns}</div>`;
}
// One line at the top of a column. The text stays in this tab until it is added
// or cancelled, including across a redraw, another page or a reload.
let quickAdd;
function quickAddKey() {
  return homeKey("quickAdd");
}
function keepQuickAdd(next) {
  quickAdd = next;
  try {
    if (next?.text) sessionStorage.setItem(quickAddKey(), JSON.stringify(next));
    else sessionStorage.removeItem(quickAddKey());
  } catch {
    // The open field still works without tab storage.
  }
}
function quickAddField(stage) {
  if (quickAdd === undefined) {
    try {
      quickAdd = JSON.parse(sessionStorage.getItem(quickAddKey()));
    } catch {
      quickAdd = null;
    }
  }
  if (cannotEditBoard() || quickAdd?.p !== p || quickAdd.stage !== stage) return "";
  return `<form class="quick-add" data-quick-add><input name="title" aria-label="New task in ${stages[stage]}" placeholder="Task title" autocomplete="off" enterkeyhint="done" value="${esc(quickAdd.text)}"><div class="wrap"><button class="primary">Add</button>${btn("quickAddForm", "More details", "", "blue")}<span class="grow"></span>${ib("quickAddClose", "Cancel", "X")}</div></form>`;
}
function openQuickAdd(stage) {
  keepQuickAdd({ p, stage, text: quickAdd?.p === p ? quickAdd.text : "" });
  render();
  focusQuickAdd();
}
function focusQuickAdd() {
  const input = app.querySelector(".quick-add input");
  input?.focus();
  input?.setSelectionRange(input.value.length, input.value.length);
}
function closeQuickAdd() {
  const stage = quickAdd?.stage;
  keepQuickAdd(null);
  render();
  app.querySelector(`[data-a="quickAdd:${stage}"]`)?.focus({ preventScroll: true });
}
// Open the full form with the typed title. An earlier unfinished task keeps its own draft.
function quickAddDetails() {
  const { stage, text } = quickAdd;
  const title = app.querySelector(".quick-add input")?.value ?? text;
  const unfinished = db.draft?.trim() || db.draftSteps?.trim() || db.taskDraft?.description?.trim();
  keepQuickAdd(null);
  if (unfinished) {
    show("New task", taskFields([title, "", {}], false, stage), "create:" + stage);
    const form = screens.at(-1).content.querySelector("form");
    form.dataset.template = "";
    bindChecklist(form);
  } else {
    db.draft = title;
    if (title) save(true);
    action("new:" + stage);
  }
  const input = screens.at(-1).content.querySelector("[name=title]");
  input.focus();
  input.setSelectionRange(title.length, title.length);
}
function addQuickTask(form) {
  const title = form.elements.title.value.trim();
  if (!title || cannotEditBoard()) return form.elements.title.focus();
  const taskId = Math.max(0, ...db.tasks.map((t) => t.id)) + 1;
  db.tasks.unshift({
    title, priority: 2, id: taskId, s: quickAdd.stage, type: 0, owner: newTaskOwner(), p, bin: "",
    checks: [], events: [], reviewer: -1, minutes: 0, desc: "", date: "", output: "",
  });
  keepQuickAdd({ ...quickAdd, text: "" });
  save();
  render();
  focusQuickAdd();
  const shown = app.querySelector(`.card[data-a="open:${taskId}"]`);
  toast(`Added VK-${taskId}.${shown ? "" : " Your filter hides it."} Type another, or press Escape to finish.`);
}
document.addEventListener("input", (e) => {
  if (e.target.closest("[data-quick-add]")) keepQuickAdd({ ...quickAdd, text: e.target.value });
});
document.addEventListener("submit", (e) => {
  if (!e.target.matches("[data-quick-add]")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  addQuickTask(e.target);
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.isComposing || !e.target.closest?.("[data-quick-add]")) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  closeQuickAdd();
}, true);
function changeBoardPreference(key, value) {
  (db.projectViews ??= {})[p] = { ...projectPrefs(), [key]: value };
  commit();
  app
    .querySelector(
      key !== "stage"
        ? "[data-a=options]"
        : ".stage-picker [aria-pressed=true]",
    )
    ?.focus({ preventScroll: true });
}
function renameInline(trigger, item, draft) {
  if (app.querySelector(".rename-task")) return;
  $("#toast").textContent = "";
  const form = document.createElement("form");
  form.className = "inline-editor rename-task wrap";
  form.dataset.task = item.id;
  form.innerHTML =
    '<input class="grow" aria-label="Task title" required><button class="primary">Save</button><button type="button">Cancel</button>';
  const input = form.querySelector("input");
  input.defaultValue = item.title;
  input.value = draft?.value ?? item.title;
  const cancel = () => {
    form.replaceWith(trigger);
    trigger.focus();
  };
  form.lastChild.onclick = cancel;
  form.onkeydown = (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    if (title === item.title || cannotEditBoard()) return cancel();
    changeWork(item);
    item.title = title;
    log(item, "Edited task");
    save(false, undefined, () =>
      toast("Renamed VK-" + item.id),
    );
    render();
    focusBoardItem(item.id);
  };
  trigger.replaceWith(form);
  input.focus();
  if (draft)
    input.setSelectionRange(
      draft.selectionStart,
      draft.selectionEnd,
      draft.selectionDirection,
    );
  else input.select();
}
function boardItemButton(taskId) {
  return page === "task"
    ? app.querySelector("button.edit")
    : app.querySelector(`main [data-a="open:${taskId}"]:is(.card,.task-row)`);
}
function renderBoardUpdate({ rejectedMove = false } = {}) {
  const restoreTransfer = document.querySelector("vk-transfer")?.preserveFocus();
  const focused = document.activeElement.closest("main .card,main .task-row");
  // Only a local rollback can carry a draft over. Access changes must clear it.
  const draft = rejectedMove && app.querySelector(".rename-task input");
  const taskId = draft && Number(draft.form.dataset.task);
  render();
  restoreTransfer?.();
  if (draft && !cannotEditBoard()) {
    const item = db.tasks.find((t) => t.id === taskId);
    const trigger = boardItemButton(taskId);
    if (item && trigger) return renameInline(trigger, item, draft);
  }
  if (page === "project" && focused)
    focusBoardItem(Number(focused.dataset.a.split(":")[1]), true);
}
function focusBoardItem(taskId, preventScroll = false) {
  const target = boardItemButton(taskId);
  if (target?.getClientRects().length) target.focus({ preventScroll });
  else
    (app.querySelector(".stage-picker [aria-pressed=true]")?.getClientRects()
      .length
      ? app.querySelector(".stage-picker [aria-pressed=true]")
      : app.querySelector(".tabs .chosen")
    )?.focus();
}
function boardKey(e) {
  if (
    typeof screens === "undefined" ||
    !e.target.closest ||
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.metaKey ||
    e.ctrlKey ||
    e.shiftKey ||
    chatOpen ||
    screens.length ||
    menu ||
    bulk ||
    e.target.isContentEditable ||
    e.target.closest(
      "input,textarea,select,form,[role=textbox],dialog,[popover]",
    ) ||
    document.querySelector("dialog[open],#actions,.rename-task,:popover-open")
  )
    return;
  const digit = ["Digit1", "Digit2"].indexOf(e.code);
  if (e.altKey && digit !== -1) {
    e.preventDefault();
    if (e.repeat) return;
    const target = db.projects.map((_, i) => i).filter(activeProject)[digit];
    if (target === undefined) return toast("Project unavailable.");
    return switchProject(target);
  }
  const card = e.target.closest("main .card,main .task-row");
  const title = e.target.closest("main button.edit[data-a=edit]");
  if (!card && !title) return;
  const item = card
    ? db.tasks.find((t) => t.id === Number(card.dataset.a.split(":")[1]))
    : task();
  if (!item || item.bin) return;
  const key = e.altKey ? { ArrowLeft: "[", ArrowRight: "]" }[e.key] : e.key;
  if (!["F2", "[", "]", "d"].includes(key)) return;
  e.preventDefault();
  if (e.repeat) return;
  if (cannotEditBoard()) return toast("Your role cannot edit shared work.");
  if (key === "F2") return title ? action("edit") : renameInline(card, item);
  const next = key === "d" ? 3 : item.s + (key === "]" ? 1 : -1);
  if (!stages[next] || next === item.s)
    return toast("Already " + stages[item.s] + ".");
  const changed = move(item, next);
  if (changed) toast("VK-" + item.id + " · " + stages[item.s]);
  if (page === "project" || title) focusBoardItem(item.id);
}
document.addEventListener("keydown", boardKey);

const listFields = ["ID", "Title", "Stage", "Owner", "Checks"];
function listOrder(tasks) {
  const { sortBy, descending } = projectPrefs();
  if (sortBy === undefined) return tasks;
  if (sortBy === 5 || sortBy === 6) {
    // Dates are local ISO days. Finished work never outranks active work.
    const group = (t) => t.s === 3 ? 2 : sortBy === 5 && t.block ? 0 : 1;
    const due = (t) => t.s === 3 ? "" : t.date || "";
    return tasks.slice().sort((a, b) =>
      group(a) - group(b) ||
      Number(!due(a)) - Number(!due(b)) ||
      due(a).localeCompare(due(b)) ||
      a.id - b.id
    );
  }
  const key = [
    (t) => t.id,
    (t) => t.title,
    (t) => t.s,
    (t) => db.people[t.owner] || "Unassigned",
    (t) => (t.checks.length ? done(t) / t.checks.length : -1),
  ][sortBy];
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });
  return tasks.slice().sort((a, b) => {
    const x = key(a),
      y = key(b);
    return (
      (descending ? -1 : 1) *
      (typeof x === "number" ? x - y : collator.compare(x, y))
    );
  });
}
function listSortControls() {
  const { sortBy, descending } = projectPrefs();
  const orders = ["Blocked first", "Due soon", "Original order"]
    .map((name, i) => {
      const current = i === 2 ? sortBy === undefined : sortBy === i + 5;
      return `<button type="button" class="${current ? "border blue" : ""}" data-a="sortTasks:${i + 5}" aria-pressed="${current}">${current ? I("Check") : ""}${name}</button>`;
    }).join("");
  return `<div class="wrap" role="group" aria-label="List order">${orders}</div><div class="task-sort" role="group" aria-label="Sort tasks">${listFields
    .map((label, i) => {
      const current = i === sortBy;
      const direction = descending ? "descending" : "ascending";
      return `<button type="button" data-a="sortTasks:${i}" aria-pressed="${current}" aria-label="Sort by ${label}${current ? ", " + direction : ""}">${label}${current ? I(descending ? "ArrowDown" : "ArrowUp") : ""}</button>`;
    })
    .join("")}<span class="muted">Due date</span></div>`;
}
function sortTasks(index) {
  const old = projectPrefs();
  const next = { ...old };
  if (index === 7) {
    delete next.sortBy;
    delete next.descending;
  } else {
    next.sortBy = index;
    next.descending = index < 5 && index === old.sortBy && !old.descending;
  }
  (db.projectViews ??= {})[p] = next;
  commit();
  // Search can sort a List with no matching tasks and no sort controls.
  const control = app.querySelector(`[data-a="sortTasks:${index}"]`);
  (control ?? app.querySelector(".tabs .chosen"))?.focus({ preventScroll: true });
}
function taskList(tasks) {
  if (!tasks.length)
    return filter > 0 || projectPrefs().tasks
      ? `<div class="wrap">No tasks match these filters.${btn("clearOwner", "Clear filter", "", "blue")}</div>`
      : empty("No tasks here.");
  return (
    listSortControls() +
    tasks
      .map((t) => {
        const blocked = t.block && t.s !== 3;
        const owner = teamBoard()
          ? memberLabel(t.owner)
          : db.people[t.owner] || "Unassigned";
        return `<button type="button" class="task-row" ${cannotEditBoard() ? "" : 'aria-keyshortcuts="F2 [ ] D"'} data-a="open:${t.id}">
      <small class="task-number">VK-${t.id}</small>
      <span class="task-name"><strong>${esc(t.title)}</strong>${priorityLabel(t)}<span class="next-step ${blocked ? "danger" : "muted"}">${esc(nextAction(t))}</span>${taskResponsibilities(t, "list")}${holderLine(t)}</span>
      <span class="task-stage row">${stage(t.s)}${blocked ? '<span class="danger">Blocked</span>' : stages[t.s]}</span>
      <span class="task-owner row">${av(t.owner)}${esc(owner)}</span>
      <span class="task-progress row">${t.checks.length ? I("ListChecks") + done(t) + "/" + t.checks.length : "No checks"}</span>
      ${dueLabel(t)}</button>`;
      })
      .join("")
  );
}
function listNeighbors() {
  const tasks = orderedTasks();
  const at = tasks.findIndex((t) => t.id === id);
  if (at < 0 || tasks.length === 1) return [];
  return [tasks[at - 1], tasks[at + 1]];
}
function listNavigation() {
  const adjacent = listNeighbors();
  if (!adjacent.length) return "";
  return `<nav class="wrap task-nav" aria-label="Tasks in list order">${adjacent.map((t, i) => `<button type="button" class="border" data-a="adjacent:${i}" ${t ? 'title="' + esc(t.title) + '"' : "disabled"}>${i ? "Next task" : "Previous task"}</button>`).join("")}</nav>`;
}
function adjacentTask(i) {
  const t = listNeighbors()[i];
  if (!t) return;
  const comment = app.querySelector('form[data-form="comment"] input');
  if (comment?.value.trim()) {
    toast("Post or clear your comment before changing tasks.");
    comment.focus();
    return;
  }
  openTask(t.id);
  const nav = app.querySelector(".task-nav");
  (
    nav?.querySelector(`[data-a="adjacent:${i}"]:enabled`) ||
    nav?.querySelector("button:enabled")
  )?.focus();
}
