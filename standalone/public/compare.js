// Activity is the entry point for field comparisons. Recheck the account on each fresh read.
async function latestWorkspace(historyPanel) {
  const next = await api("state");
  if (
    next.login ||
    next.workspace !== session.workspace ||
    next.accounts[next.slot].id !== db.accounts[me].id ||
    next.accounts[next.slot].role === "removed"
  ) {
    leaveSession();
    throw Error("Access changed.");
  }
  if (next.accounts[next.slot].role !== db.accounts[me].role) {
    // Closing task history refreshes permissions without discarding a local comment.
    if (historyPanel) historyPanel.close();
    else leaveSession();
    throw Error("Access changed.");
  }
  return next;
}
function historyDisplay(field,value){
 return typeof value==="number"&&["owner","reviewer","priority","type","s","p"].includes(field)?conflictValue(field,value,db):value;
}
function displayChange(value) {
  return value === null || value === undefined
    ? "Value unavailable"
    : value === ""
      ? "Empty"
      : String(value);
}
function pair(label, value) {
  return (
    '<div class="field-value"><b>' +
    esc(label) +
    "</b><p>" +
    esc(displayChange(value)) +
    "</p></div>"
  );
}
async function fieldHistory() {
  if (saving || queued || failed)
    return toast("Finish saving before opening history.");
  const target = task().id;
  const panel = document.createElement("dialog");
  panel.className = "stack sync-warning compare";
  panel.dataset.fieldHistory = "";
  panel.setAttribute("aria-label", "Task history");
  panel.innerHTML =
    '<div class="bar"><h2>Task history · VK-' +
    target +
    '</h2><button>Close</button></div><div class="stack history-list"></div><p role="status">Loading changes…</p>';
  const list = panel.querySelector(".history-list"),
    status = panel.querySelector("[role=status]");
  panel.querySelector("button").onclick = () => panel.close();
  panel.onclose = () => {
    panel.remove();
    void refresh().catch(() => {});
  };
  document.body.append(panel);
  openReview(panel);
  async function preview(row, field) {
    const draft = historyModel.proposed(row, field);
    try {
      const state = await latestWorkspace(panel);
      const current = state.shared.tasks.find((t) => t.id === target);
      if (!current) throw Error("Task unavailable.");
      const label = historyModel.fields[field];
      const actor = state.accounts.find((a) => a.id === row.actor);
      list.innerHTML =
        "<h3>Restore " +
        esc(label.toLowerCase()) +
        "?</h3><small>" +
        esc(actor?.name || "Unknown author") +
        " · " +
        esc(new Date(row.at).toLocaleString()) +
        " · revision " +
        row.revision +
        "</small>" +
        pair("Current", historyDisplay(field,historyModel.visibleValue(field,current[field]))) +
        pair("Proposed", historyDisplay(field,draft)) +
        '<div class="wrap"><button class="primary">Restore field</button><button>Cancel</button></div>';
      const [apply, cancel] = list.querySelectorAll("button");
      const mutation = crypto.randomUUID();
      status.textContent =
        current.s === 3
          ? "Reopen this task before restoring a field."
          : draft === current[field]
            ? "This value is already current."
            : "Only this field will change.";
      apply.disabled =
        draft === current[field] || current.s === 3 || cannotEditBoard();
      cancel.onclick = () => panel.close();
      cancel.focus();
      apply.onclick = async () => {
        apply.disabled = true;
        try {
          await api("restore-field", {
            task: target,
            seq: row.seq,
            field,
            revision: state.revision,
            version: state.version,
            mutation,
          });
          const saved = await latestWorkspace(panel);
          session = saved;
          db = workspace(saved);
          panel.close();
          render();
          toast(label + " restored.");
        } catch (e) {
          status.textContent = e.message;
          if (e.status === 409) {
            apply.textContent = "Compare again";
            apply.onclick = () => preview(row, field);
          }
          apply.disabled = false;
        }
      };
    } catch (e) {
      status.textContent = e.message;
    }
  }
  async function load(before, button) {
    if (button) button.disabled = true;
    status.textContent = "Loading changes…";
    try {
      const result = await api("history", { task: target, before });
      if (!panel.isConnected) return;
      button?.remove();
      status.textContent = result.rows.length
        ? ""
        : "No recorded field changes. Earlier activity stays on the task.";
      const attempts = new Map(
        goalModel
          .evidenceTrail(db, target)
          .map(({ result }) => [result.id, result]),
      );
      for (const row of result.rows) {
        const item = document.createElement("section");
        const actor = db.accounts.find((a) => a.id === row.actor);
        item.innerHTML =
          "<b>" +
          esc((row.agent ? row.agent + " · authorized by " : "") + (actor?.name || "Unknown author")) +
          "</b> <small>" +
          esc(new Date(row.at).toLocaleString()) +
          " · revision " +
          row.revision +
          "</small>";
        if (row.created)
          item.insertAdjacentHTML("beforeend", "<p>Created task</p>");
        else
          for (const [key, values] of Object.entries(row.delta)) {
            if (key === "events" && Object.keys(row.delta).length > 1) continue;
            const block = document.createElement("div");
            block.className = "field-value";
            block.innerHTML = "<h3>" + esc(historyModel.fields[key]) + "</h3>";
            if (key === "goalResult") {
              block.innerHTML += "<p>" + esc(displayChange(values[1])) + "</p>";
              const match = attempts.get(
                historyModel.recordedResult(row, db.goalEvents),
              );
              if (match) {
                block.insertAdjacentHTML(
                  "beforeend",
                  attemptLink(task(), match),
                );
                block.querySelector("a").onclick = (e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  panel.close();
                  if (location.hash === e.currentTarget.hash) openTaskLink();
                };
              }
            } else if (values.some((v) => v !== null))
              block.innerHTML +=
                "<p>" + esc(values.map(v=>displayChange(historyDisplay(key,v))).join(" → ")) + "</p>";
            else block.innerHTML += "<small>Updated</small>";
            if (
              !cannotEditBoard() &&
              historyModel.proposed(row, key) !== null
            ) {
              const compare = document.createElement("button");
              compare.className = "border";
              compare.textContent =
                "Compare " + historyModel.fields[key].toLowerCase();
              compare.onclick = () => preview(row, key);
              block.append(compare);
            }
            item.append(block);
          }
        list.append(item);
      }
      if (result.more) {
        const more = document.createElement("button");
        more.textContent = "Older changes";
        more.onclick = () => load(result.rows.at(-1).seq, more);
        list.append(more);
      }
    } catch (e) {
      if (!panel.isConnected) return;
      if ([401, 403, 404].includes(e.status)) {
        list.replaceChildren();
      } else if (button) {
        button.disabled = false;
      } else {
        const retry = document.createElement("button");
        retry.className = "border";
        retry.textContent = "Retry";
        retry.onclick = () => load(undefined, retry);
        list.append(retry);
      }
      status.textContent = e.message;
    }
  }
  await load();
}

// Keep writes ordered. Rebuild each queued transition against its predecessor,
// giving every changed request a new mutation ID and retaining its save callbacks.
async function prepareConflict(entry) {
  const next = await latestWorkspace();
  if (
    ending ||
    viewer() ||
    !next.shared ||
    (next.revision === session.revision && next.version === session.version)
  )
    return;
  const fresh = workspace(next);
  const plan = planTasks(acknowledged.get(session), entry.data, fresh, me);
  if (!plan) return;
  if (screens.length || document.querySelector(".rename-task,.inline-editor")) {
    return {
      plan: {
        blocked:
          "An editor is still open. Keep your draft and reopen it on the latest board.",
      },
    };
  }
  const tail = [...pending];
  const automatic =
    !entry.rebased &&
    !tail.length &&
    !chatOpen &&
    !document.querySelector("dialog[open]") &&
    plan.changes?.length &&
    plan.changes.every((c) => !c.conflict);
  const entries = [entry, ...tail];
  function reviewAt(index, plan, staged) {
    function accept(selected) {
      if (
        ending ||
        pending.length !== tail.length + (failed ? 1 : 0) ||
        tail.some((e, i) => pending[i + (failed ? 1 : 0)] !== e)
      )
        throw Error(
          "More edits are waiting. Download your copy before reloading.",
        );
      const replacements = staged.slice();
      let board;
      for (let i = index; i < entries.length; i++) {
        const original = entries[i];
        const step =
          i === index
            ? plan
            : planTasks(entries[i - 1].data, original.data, board, me);
        if (!step || (step.remap && i < entries.length - 1))
          throw Error(
            "Another queued edit depends on this change. Download your copy before reloading.",
          );
        if (
          i !== index &&
          (step.blocked || step.changes.some((c) => c.conflict))
        )
          return reviewAt(i, step, replacements);
        board = step.build(i === index ? selected : step.changes);
        replacements.push({
          ...original,
          mutation: crypto.randomUUID(),
          data: board,
          rebased: true,
          beforeMove:
            original.beforeMove &&
            (replacements.at(-1)?.data ?? fresh).tasks.find(
              (t) => t.id === original.beforeMove.id,
            ),
        });
      }
      session = next;
      db = structuredClone(board);
      if (
        plan.remap &&
        id === plan.remap.from &&
        selected.some((c) => c.create)
      ) {
        id = plan.remap.to;
        replaceAddress();
      }
      pending.splice(0, pending.length, ...replacements);
      queued = board;
      failed = false;
      if (!activeProject(p)) p = firstActive();
      if (page === "task" && (!task() || !activeProject(task().p)))
        page = p < 0 ? "archive" : "project";
      if (!screens.length && !chatOpen) renderBoardUpdate();
      draftShelf.notice("Saving…", 0);
    }
    return {
      plan,
      automatic,
      accept,
      fresh,
      local: entries[index].data,
      more: index < entries.length - 1,
      multiple: entries.length > 1,
    };
  }
  return reviewAt(0, plan, []);
}

function conflictValue(field, value, board) {
  if (value == null) return "Empty";
  switch (field) {
    case "priority":return priorityNames[value];
    case "s":
      return stages[value];
    case "p":
      return board.projects[value];
    case "type":
      return board.types[value];
    case "owner":
    case "reviewer":
      return board.people[value] || "Unassigned";
    case "watchers":
      return value
        .map(
          (id) =>
            board.accounts.find((a) => a.id === id)?.name || "Former member",
        )
        .join(", ");
    case "checks":
      return value
        .map(
          ([title, done, helper]) =>
            (done ? "☑ " : "☐ ") + title + (helper ? " · " + helper : ""),
        )
        .join("\n");
    case "links":
      return value
        .map((l) => taskLinks.linkKinds[l.kind][0] + " VK-" + l.target)
        .join("\n");
    case "sources":
      return value.map((f) => f.name).join("\n");
    case "requirements":
      return value
        .map(
          (r) =>
            r.title + " · " + (r.version ? "Version " + r.version : "Pending"),
        )
        .join("\n");
    case "gate":
      return (
        "Evidence stage " +
        value.proof +
        " · Approval " +
        (value.approval ? "required" : "optional")
      );
    case "events":
      return value
        .slice(-3)
        .map((e) => e[1])
        .join("\n");
    case "goalEvents":
      return (
        value.at(-1)?.title ||
        value.at(-1)?.note ||
        value.at(-1)?.kind ||
        "Empty"
      );
    case "versions":
      return value.length === 1 ? "1 earlier version" : value.length + " earlier versions";
    case "started":
    case "archivedAt":
      return new Date(value).toLocaleString();
    case "bin":
      return value === "archive" ? "Archive" : value === "backlog" ? "Backlog" : "Board";
    default:
      return typeof value === "object" ? JSON.stringify(value) : value;
  }
}

function compareConflict(panel, review) {
  const { plan, fresh } = review;
  const message = panel.querySelector("p");
  message.setAttribute("role", "status");
  if (plan.blocked) {
    message.textContent = "A newer version is available. " + plan.blocked;
    return;
  }
  const tasks = new Set(plan.changes.map((c) => c.id));
  panel.querySelector("header h1").textContent =
    "Review changes" + (tasks.size === 1 ? " · VK-" + plan.changes[0].id : "");
  message.textContent =
    "Someone saved a newer version. Select the edits to apply. Unchecked fields keep their latest values.";
  const section = document.createElement("div");
  section.className = "stack";
  const apply = document.createElement("button");
  apply.textContent = review.more
    ? "Continue with selected edits"
    : "Apply selected edits";
  apply.className = "primary";
  const choices = new Map();
  const update = () => {
    apply.disabled = ![...choices.values()].some((input) => input.checked);
  };
  for (const change of plan.changes) {
    const { id, latest, mine, conflict, create } = change;
    const product = change.fields.includes("output");
    const fields = change.fields.filter((k) => !product || k !== "versions");
    const group = document.createElement("div");
    const label = fields.map((k) => historyModel.fields[k] || k).join(", ");
    const title = create ? "Create as VK-" + id : label;
    group.className = "section conflict-fields";
    group.innerHTML =
      "<h3>" +
      (tasks.size > 1 ? "VK-" + id + " · " : "") +
      esc(title) +
      (conflict && !create
        ? change.overlap
          ? " · Changed by both"
          : " · Review required"
        : "") +
      "</h3>" +
      fields
        .map((k) => {
          const prefix =
            fields.length > 1 ? (historyModel.fields[k] || k) + " · " : "";
          return (
            (create
              ? ""
              : pair(prefix + "Latest", conflictValue(k, latest[k], fresh))) +
            pair(prefix + "Your draft", conflictValue(k, mine[k], review.local))
          );
        })
        .join("") +
      (product && latest.output
        ? "<p>Applying your draft keeps the latest work as an earlier version.</p>"
        : "") +
      '<label class="conflict-choice"><input type="checkbox">' +
      (create ? "Create separate task" : "Use my " + esc(label.toLowerCase())) +
      "</label>";
    const input = group.querySelector("input");
    input.checked = !conflict;
    input.onchange = update;
    choices.set(change, input);
    section.append(group);
  }
  update();
  apply.onclick = () => {
    if (apply.disabled) return;
    try {
      const following = review.accept(
        plan.changes.filter((c) => choices.get(c).checked),
      );
      if (following) {
        section.remove();
        compareConflict(panel, following);
        panel.scrollTop = 0;
        return;
      }
      panel.close();
      savingDone = flush();
    } catch (error) {
      message.textContent = error.message;
      message.scrollIntoView();
    }
  };
  if (choices.size || review.more) {
    if (!choices.size) {
      apply.disabled = false;
      apply.textContent = "Continue to next edit";
    }
    section.append(apply);
  } else
    message.textContent = "The latest version already includes your edits.";
  const actions = panel.querySelector(".review-body > .wrap");
  actions.lastElementChild.textContent = review.multiple
    ? "Use latest for all edits"
    : "Use latest";
  actions.before(section);
}
