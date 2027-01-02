// The first steps for this person on this board. Each one checks itself off from
// the work itself. A finished step stays finished, and the record stays on this device.
const gettingStarted = (() => {
  const key = () => "vk.firstSteps." + session.workspace + "." + (session.personal ? "me" : db.accounts[me].id);
  function read() {
    try {
      return JSON.parse(localStorage.getItem(key())) || {};
    } catch {
      return {};
    }
  }
  function write(values) {
    try {
      localStorage.setItem(key(), JSON.stringify({ ...read(), ...values }));
    } catch {
      // Without storage, steps are checked from the board each time.
    }
  }
  // Demo projects are for looking around. They never complete a step.
  const own = (t) => t && db.demoIds?.[t.p] == null;
  const ownTasks = () => db.tasks.filter(own);
  const atSettings = (id) => page === "settings" && settingsRoute()?.id === id;
  const finish = (mine) => ({
    id: "finish",
    title: mine ? "Finish a task assigned to you." : "Finish a task.",
    text: "Choose Start, check off each item, then choose Complete. The next step is always under the title.",
    label: "Open a task",
    done: () => ownTasks().some((t) => t.s === 3 && (!mine || t.owner === me)),
    ready: () => unfinished(mine) != null,
    // Its own name, so Back still returns to the row or card.
    act: () => "openStep:" + unfinished(mine).id,
  });
  const unfinished = (mine) =>
    activeTasks().find((t) => own(t) && !t.bin && t.s !== 3 && (!mine || t.owner === me));
  const steps = {
    add: {
      id: "add",
      title: "Add a task.",
      text: "Give it a title. Set an owner and due date now, or later in Properties.",
      // Not "New task": demo plans find the header's button by that name.
      label: "Add a task",
      done: () => ownTasks().length > 0,
      act: () => "new",
    },
    backup: {
      id: "backup",
      title: "Back up your board.",
      text: "It’s saved only on this device. Keep a backup file somewhere else.",
      label: "Open backups",
      done: () => !!boardSafety.read().saved,
      act: () => "directory:maintenance",
    },
    serverBackup: {
      id: "backup",
      title: "Check your backup.",
      text: "The server saves a copy each day. See when the last one was made, and keep another copy elsewhere.",
      label: "Open backups",
      done: () => atSettings("maintenance"),
      act: () => "directory:maintenance",
    },
    invite: {
      id: "invite",
      title: "Invite a teammate.",
      text: "Create a link for one person and send it privately.",
      label: "Invite",
      done: () => db.accounts.length > 1 || !!db.invites?.length,
      act: () => "invite",
    },
    assigned: {
      id: "assigned",
      title: "See your work.",
      text: "My work lists what’s assigned to you and what’s due.",
      label: "Open My work",
      done: () => page === "mine",
      act: () => "go:mine",
    },
    reviews: {
      id: "reviews",
      title: "Check your reviews.",
      text: "When someone asks you to check their work, it waits here for your decision.",
      label: "Open reviews",
      done: () => page === "mine" && view === 1,
      act: () => "waitingReviews",
    },
    look: {
      id: "look",
      title: "Read a task.",
      text: "Open a project, then a task, to see its plan, results and history. You have read-only access.",
      label: "Open projects",
      done: () => page === "task" && own(task()),
      act: () => "projects",
    },
  };
  function list() {
    if (session.personal) return [steps.add, finish(), steps.backup];
    if (db.accounts[me].role === "owner")
      return [steps.add, finish(), steps.invite, steps.serverBackup];
    if (reviewerOnly()) return [steps.look, steps.reviews];
    if (cannotEditBoard()) return [steps.look];
    return [steps.assigned, finish(true), steps.reviews];
  }
  // Remember each finished step, so removing a task later doesn't undo it.
  function current() {
    const saved = read().done || [];
    const now = list().map((step) => ({ ...step, finished: saved.includes(step.id) || !!step.done() }));
    const added = now.filter((step) => step.finished && !saved.includes(step.id));
    if (added.length) write({ done: [...saved, ...added.map((step) => step.id)] });
    return now;
  }
  const button = (step, kind = "border") =>
    step.ready && !step.ready() ? "" : btn(step.act(), step.label, "", kind);
  function html() {
    const all = current();
    const next = all.find((step) => !step.finished);
    return `<ol class="steps">${all
      .map((step) => `<li${step.finished ? " data-done" : ""}><b>${step.title}</b>${step.finished ? ' <small class="step-done">Done</small>' : ` ${step.text}`}${step === next && button(step) ? `<div>${button(step, "primary")}</div>` : ""}</li>`)
      .join("")}</ol>`;
  }
  // Someone who moved a full board here already knows the first steps.
  const isNew = () => list().every((step) => step.id !== "add") || ownTasks().length < 10;
  let strip;
  function update() {
    if (ending) return;
    const all = current();
    const next = all.find((step) => !step.finished);
    const empty = page === "project" && view === 0 && !db.tasks.length && db.projects.length === 1;
    const show = next && ["project", "mine"].includes(page) && !empty && !screens.length &&
      !read().hidden && (isNew() || read().shown) && !document.querySelector(".board-safety:not(.first-steps)");
    if (!show) {
      strip?.remove();
      strip = null;
      return;
    }
    const text = `<p class="grow"><b>Getting started · ${all.filter((step) => step.finished).length} of ${all.length} done.</b> Next: ${next.title}</p>${button(next)}${btn("guide", "All steps")}${btn("hideSteps", "Hide")}`;
    if (strip?.isConnected && strip.dataset.next === next.id) return;
    strip?.remove();
    strip = document.createElement("section");
    strip.className = "wrap board-safety first-steps";
    strip.dataset.next = next.id;
    strip.setAttribute("aria-label", "Getting started");
    strip.innerHTML = text;
    draftShelf.notices.append(strip);
  }
  function hide() {
    write({ hidden: true, shown: false });
    render();
    toast("Hidden. Help has these steps.");
    app.querySelector("main h1, main button")?.focus({ preventScroll: true });
  }
  function reopen() {
    write({ hidden: false, shown: true });
    go("project");
  }
  return {
    html, update, hide, reopen,
    finished: (id) => write({ done: [...new Set([...(read().done || []), id])] }),
    hidden: () => !!read().hidden && current().some((step) => !step.finished),
  };
})();
