// Native workspace Chat uses the same reviewed checklist flow as Connections.
// The selected task supplies a project boundary, never worker input.
function chatWorkTask(taskId) {
  if (browserBoard || !session.local || db.accounts[me]?.role !== "owner" || db.boardOnly) return;
  const row = db.tasks.find(task => task.id === taskId);
  if (row && !row.bin && row.s < 2 && activeProject(row.p) && taskLinks.visibleTask(db, row)) return row;
}

function chatWorkAction(slot, board = db) {
  const action = board.actions?.[slot];
  if (Number.isInteger(slot) && slot >= 0 && action?.runner === "checklist.open" &&
      action.effect === "Read only" && !board.removedActions?.includes(slot)) return action;
}

function bindChatWork(panel, context) {
  const linked = chatWorkTask(context.linkedTask?.id);
  if (!linked || archivedChats || !db.actions?.some((_, slot) => chatWorkAction(slot))) return;
  const controls = panel.querySelector(".chat-sources")?.previousElementSibling;
  if (!controls) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "border";
  button.textContent = "Run Library action";
  button.onclick = () => {
    const task = chatWorkTask(linked.id);
    if (!task || task.p !== linked.p || chatContext().linkedTask?.id !== task.id || archivedChats) return;
    minimizeChat();
    show("Run Library action", '<p data-chat-work-context></p><section class="stack" data-chat-work-actions></section><p role="status"></p>');
    const screen = screens.at(-1).content;
    screen.querySelector("[data-chat-work-context]").textContent = "VK-" + task.id + " · " + task.title;
    openChatWork(screen, task);
  };
  controls.append(button);
}

async function openChatWork(screen, task) {
  const workspace = session.workspace;
  const actor = db.accounts[me].id;
  const content = screen.querySelector("[data-chat-work-actions]");
  const message = screen.querySelector("[role=status]");
  const ready = () => screen.isConnected && session.workspace === workspace &&
    db.accounts[me]?.id === actor && chatWorkTask(task.id)?.p === task.p;
  function controls(parent) {
    const row = document.createElement("div");
    row.className = "wrap";
    parent.append(row);
    return row;
  }
  function button(parent, label, action, style = "border") {
    const control = document.createElement("button");
    control.type = "button";
    control.className = style || "border";
    control.textContent = label;
    control.onclick = async () => {
      if (!ready() || control.disabled) return;
      control.disabled = true;
      try {
        await action();
      } catch (error) {
        if (ready()) message.textContent = error.message;
      } finally {
        control.disabled = false;
      }
    };
    parent.append(control);
    return control;
  }
  const owner = (command, data = {}) => api("connections/owner", { ...data, workspace, version: 1, command });
  async function checkTask(slot, name) {
    const state = await api("state");
    const board = state.shared;
    const row = board?.tasks?.find(row => row.id === task.id);
    if (!ready() || state.workspace !== workspace || state.accounts?.[state.slot]?.id !== actor ||
        state.accounts[state.slot].role !== "owner" || !state.local || !row ||
        row.p !== task.p || row.bin || row.s >= 2 || board.archived?.includes(row.p) ||
        chatWorkAction(slot, board)?.name !== name) {
      throw Error("The task or Library action changed. Reopen the current task to continue.");
    }
  }
  async function choose(grant, actionName) {
    await checkTask(grant.libraryAction, actionName);
    const { checklistConnection } = await import("./checklist-connection.js");
    if (!ready()) return;
    let sent = false;
    const call = async (command, data) => {
      if (!["previewWorker", "runWorker"].includes(command) || data.grantId !== grant.grantId) {
        throw Error("Choose the current Library action.");
      }
      await checkTask(grant.libraryAction, actionName);
      if (command === "runWorker") {
        if (sent) throw Error("Check the receipt before running this action again.");
        sent = true;
      }
      const result = await owner(command, data).catch(error => {
        if (command === "runWorker" && !error.status) {
          throw Error("The run may have started. Check its receipt in Settings before trying again.");
        }
        throw error;
      });
      if (command === "previewWorker" && (result.actionName !== actionName ||
          String(result.identity?.project) !== String(task.p))) {
        throw Error("The approved action changed. Choose it again.");
      }
      return result;
    };
    message.textContent = "";
    await checklistConnection({
      parent: content, app: grant, button, controls, call, load, ready, message,
    });
  }
  async function load() {
    message.textContent = "Checking for active Library actions…";
    content.replaceChildren();
    const matches = [];
    let before;
    do {
      const result = await owner("list", before === undefined ? {} : { before });
      if (!ready()) return;
      if (result.paused) break;
      for (const grant of result.entries) {
        const action = chatWorkAction(grant.libraryAction);
        if (action && grant.action === "work.run" && grant.project === String(task.p) &&
            grant.state === "active" && grant.expires > Date.now() &&
            grant.used < grant.maxRequests && !grant.active) matches.push({ grant, action });
      }
      before = result.next ?? undefined;
    } while (before !== undefined);
    if (!ready()) return;
    message.textContent = matches.length
      ? "Choose an approved action. Only text you paste and confirm is sent to the worker."
      : "Connect and resume a read-only checklist action for this project in Settings.";
    for (const { grant, action } of matches) {
      button(controls(content), action.name + " · " + grant.caller, () => choose(grant, action.name));
    }
    content.querySelector("button")?.focus();
  }
  try {
    await load();
  } catch (error) {
    if (ready()) message.textContent = error.message;
  }
}
