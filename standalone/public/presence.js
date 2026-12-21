// One heartbeat per tab. The host combines tabs and devices by account.
const presence = (() => {
  let people = new Map(),
    lastReply = 0,
    lastSent = "",
    pending;
  const label = (person) =>
    !person
      ? "Disconnected"
      : person.away
        ? "Away"
        : person.editing.length
          ? "Editing"
          : "Online";
  function draw() {
    if (session.personal || db.accounts.length < 2) return;
    for (const node of app.querySelectorAll("[data-presence]")) {
      const slot = Number(node.dataset.presence);
      if (!db.accounts[slot] || db.accounts[slot].role === "removed") continue;
      const status = label(people.get(slot));
      if (node.dataset.state === status) continue;
      node.dataset.state = status;
      if (node.classList.contains("avatar")) {
        node.title = db.people[slot] + " · " + status;
        node.setAttribute("aria-label", node.title);
        node.setAttribute("role", "img");
      } else node.textContent = status;
    }
    const hint = app.querySelector("[data-editors]");
    if (!hint) return;
    const editors = [...people.values()]
      .filter(
        (person) =>
          person.slot !== me &&
          db.accounts[person.slot] &&
          db.accounts[person.slot].role !== "removed" &&
          person.editing.includes(id),
      )
      .map((person) => db.people[person.slot]);
    const fields = [
      ...new Set(
        [...people.values()]
          .filter((p) => p.slot !== me)
          .map((p) => p.fields?.[id])
          .filter(Boolean),
      ),
    ];
    const text = editors.length
      ? editors.join(", ") +
        (editors.length === 1 ? " is" : " are") +
        " editing this task" +
        (fields.length ? " · " + fields.join(", ") : "")
      : "";
    if (hint.textContent !== text) hint.textContent = text;
  }
  function receive(rows) {
    people = new Map(rows.map((person) => [person.slot, person]));
    lastReply = Date.now();
    draw();
  }
  function editsTask(form) {
    return [
      "edit",
      "output",
      "block",
      "editBlock",
      "step",
      "editCheck",
      "handoff",
      "requirement",
    ].includes(form?.split(":")[0]);
  }
  function send(force = false) {
    if (ending || live?.readyState !== WebSocket.OPEN) return;
    const away = document.hidden || Date.now() - lastActivity >= 60000;
    const form = document.activeElement?.closest("form")?.dataset.form;
    const editing =
      !away &&
      page === "task" &&
      !cannotEditBoard() &&
      editsTask(form) &&
      taskLinks.visibleTask(db, task())
        ? id
        : null;
    const field =
      editing === null
        ? undefined
        : {
            edit:
              document.activeElement.name === "title" ? "Title" : "Description",
            step: "Checklist",
            editCheck: "Checklist",
            block: "Blocker",
            editBlock: "Blocker",
            output: "Work product",
            handoff: "Handoff",
            requirement: "Expected work",
          }[form.split(":")[0]];
    const message = JSON.stringify({ away, editing, field });
    if (force || message !== lastSent) live.send(message);
    lastSent = message;
  }
  let lastActivity = Date.now();
  function schedule(e) {
    if (e?.isTrusted && ["keydown", "pointerdown", "input"].includes(e.type))
      lastActivity = Date.now();
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      send();
    }, 80);
  }
  function start() {
    for (const type of [
      "focusin",
      "focusout",
      "keydown",
      "pointerdown",
      "input",
    ])
      document.addEventListener(type, schedule);
    document.addEventListener("visibilitychange", () => send(true));
    window.addEventListener("pagehide", () => live?.close());
    setInterval(() => {
      if (live?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastReply >= 35000) {
        receive([]);
        live.close();
      } else send(true);
    }, 10000);
  }
  return {
    editsTask,
    start,
    draw,
    receive,
    schedule,
    open() {
      lastReply = Date.now();
      send(true);
    },
  };
})();
