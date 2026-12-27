// Undo is a new, authorized write. Never rewind a board or remove audit entries.
let dismissUndo = () => {};
function offerUndo(label, reverse) {
  dismissUndo();
  draftShelf.notice();
  const panel = document.createElement("div");
  panel.className = "undo-notice wrap";
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const undo = document.createElement("button");
  undo.type = "button";
  undo.className = "blue";
  undo.textContent = "Undo";
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Dismiss Undo");
  close.innerHTML = I("X");
  panel.append(message, undo, close);
  draftShelf.notices.append(panel);
  message.textContent = label;
  let timer;
  dismissUndo = () => {
    clearTimeout(timer);
    panel.remove();
  };
  function expire() {
    clearTimeout(timer);
    timer = setTimeout(dismissUndo, 10000);
  }
  panel.onmouseenter = panel.onfocusin = () => clearTimeout(timer);
  panel.onmouseleave = panel.onfocusout = expire;
  close.onclick = dismissUndo;
  undo.onclick = () => {
    dismissUndo();
    try {
      reverse();
    } catch {
      toast("Could not undo this change.");
    }
  };
  expire();
}

function saveWithUndo(label, reverse) {
  dismissUndo();
  const board = db;
  save(false, undefined, () => {
    if (ending || saving || queued || failed || board !== db) return;
    const revision = session.revision,
      version = session.version;
    offerUndo(label, () => {
      if (
        ending ||
        saving ||
        queued ||
        failed ||
        board !== db ||
        revision !== session.revision ||
        version !== session.version ||
        cannotEditBoard()
      )
        return toast(
          "Work changed. Check the latest version before restoring.",
        );
      const error = reverse();
      if (error) return toast(error);
      save(false, undefined, () => draftShelf.notice("Change undone"));
      if (!screens.length) render();
    });
  });
}

function moveWithUndo(items, archive) {
  const before = items.map((t) => ({ t, bin: t.bin }));
  const pins = db.pins?.slice();
  for (const { t } of before) {
    if (archive) archiveTask(t);
    else t.bin = "backlog";
  }
  const label = archive
    ? items.length === 1
      ? "Task archived"
      : items.length + " tasks archived"
    : "Moved to backlog";
  saveWithUndo(label, () => {
    if (
      before.some(
        ({ t }) =>
          !db.tasks.includes(t) || !activeProject(t.p) || sessionBusy(t),
      )
    )
      return "Task unavailable.";
    for (const { t, bin } of before) {
      t.bin = bin;
      delete t.archivedAt;
      log(t, archive ? "Restored from Archive" : "Returned from Backlog");
    }
    if (pins) db.pins = pins;
  });
}
