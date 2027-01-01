// Drafts stay out of board snapshots, audit events and other people's feeds.
// One key per editor prevents concurrent tabs replacing an entire draft list.
const draftShelf = (() => {
  const ids = new WeakMap();
  // Do not overwrite or delete a newer edit from a different tab.
  const superseded = new Set();
  window.addEventListener("storage", (event) => {
    // Another tab can write before session.js runs. Startup reads the current shelf.
    if (typeof ending === "undefined") return;
    if (ending || !session?.accounts || !event.key?.startsWith(prefix()))
      return;
    const key = event.key.slice(prefix().length);
    superseded.add(key);
    if (
      page === "mine" &&
      view === 4 &&
      !screens.length &&
      !chatOpen &&
      !document.querySelector("dialog[open]")
    )
      render();
  });
  const conversations = new Map();
  const dirty = new Set();
  let pendingTimer, statusTimer, submitting, lastField;
  const status = document.createElement("div");
  status.id = "save-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  // Reuse the same live region and Undo handlers across board renders.
  const notices = document.createElement("div");
  notices.className = "workspace-notices";
  notices.append(status);
  document.body.append(notices);
  const prefix = () => homeKey("draft.");
  const storageKey = (key) => prefix() + key;
  let noticeDraft;
  function notice(text = "", linger = 3000, draft) {
    noticeDraft = draft;
    clearTimeout(statusTimer);
    const offline = !navigator.onLine;
    status.textContent = [offline ? "Offline" : "", text]
      .filter(Boolean)
      .join(" · ");
    status.classList.toggle("warning", text.includes("not saved"));
    if (text && linger) statusTimer = setTimeout(() => notice(), linger);
  }
  window.addEventListener("offline", () => notice());
  window.addEventListener("online", () => notice());
  if (!navigator.onLine) notice();

  function records() {
    try {
      const start = prefix();
      return Object.keys(localStorage)
        .filter((k) => k.startsWith(start))
        .flatMap((k) => {
          try {
            const row = JSON.parse(localStorage.getItem(k));
            if (
              !row ||
              !/^[\da-f-]{36}$/.test(row.key) ||
              storageKey(row.key) !== k ||
              row.role !== db.accounts[me].role ||
              !Number.isFinite(row.time)
            )
              return [];
            return [row];
          } catch {
            return [];
          }
        })
        .sort((a, b) => b.time - a.time);
    } catch {
      return [];
    }
  }
  function remove(key) {
    if (!key || superseded.has(key)) return;
    try {
      localStorage.removeItem(storageKey(key));
      return true;
    } catch {
      notice("Could not remove this draft", 0);
      return false;
    }
  }
  function clearAccount() {
    dirty.clear();
    try {
      for (const key of Object.keys(localStorage))
        if (key.startsWith(prefix())) localStorage.removeItem(key);
    } catch {}
  }
  function thread(form) {
    switch (form.dataset.form) {
      case "chat":
        return draftKey();
      case "room":
        return roomKey();
      case "comment":
        return "comment/" + id;
    }
  }
  function attach(form, key) {
    if (!key) return;
    ids.set(form, key);
    const name = thread(form);
    if (name) conversations.set(name, key);
  }
  function keyFor(form) {
    return ids.get(form) || conversations.get(thread(form));
  }
  function position(root) {
    const controls = [...root.querySelectorAll("input,textarea,select")];
    const index = controls.indexOf(document.activeElement);
    const el = index >= 0 ? document.activeElement : lastField;
    if (el?.matches("input[type=password],input[type=file]")) return;
    return {
      y: scrollY,
      open: [...root.querySelectorAll("details")].map((d) => d.open),
      index: controls.indexOf(el),
      start: el?.selectionStart,
      end: el?.selectionEnd,
      top: el?.scrollTop,
    };
  }
  function place(root, pos) {
    if (!pos || !root) return;
    root.querySelectorAll("details").forEach((d, i) => {
      if (typeof pos.open?.[i] === "boolean") d.open = pos.open[i];
    });
    const el = root.querySelectorAll("input,textarea,select")[pos.index];
    if (el && el.getClientRects().length && !el.disabled) {
      el.focus({ preventScroll: true });
      if (el.selectionStart != null && Number.isInteger(pos.start))
        el.setSelectionRange(pos.start, pos.end);
      el.scrollTop = pos.top || 0;
    }
    scrollTo(0, pos.y || 0);
  }
  function snapshot(form) {
    const kind = form.dataset.form;
    const name = thread(form);
    const row = {
      page,
      view,
      p,
      role: db.accounts[me].role,
      time: Date.now(),
      settings:
        page === "settings" && view === 8 ? settingsRoute()?.id : undefined,
      section: taskSection,
      task: page === "task" ? id : null,
      expanded: drawerExpanded,
      pos: position(form),
    };
    if (name) {
      row.text = (
        form.elements.text ||
        form.elements.title ||
        form.querySelector("textarea")
      ).value;
      if (!row.text.trim()) return null;
      row.name = name;
      if (kind !== "comment")
        row.chat = { chatScope, chatTask, threadId, roomOpen };
      row.label =
        kind === "comment"
          ? "Comment"
          : kind === "room"
            ? "Board chat"
            : "Private chat";
    } else if (form.matches(".rename-task")) {
      const input = form.querySelector("input");
      if (input.value === input.defaultValue) return null;
      row.rename = {
        task: Number(form.dataset.task),
        initial: input.defaultValue,
        value: input.value,
      };
      row.label = "Task title";
    } else {
      const saved = captureEditor(form);
      if (!saved) return;
      row.saved = saved;
      row.label = form.closest(".screen")
        ? screens.at(-1).title
        : form.getAttribute("aria-label") ||
          form.querySelector("h2,b")?.textContent ||
          form.closest("section")?.querySelector("h2")?.textContent ||
          "Edit " + names[page];
    }
    return row;
  }
  function write(form) {
    if (!form.isConnected || ending) return;
    const row = snapshot(form);
    if (row === undefined) return;
    if (!row) {
      discard(form);
      return;
    }
    const existing = keyFor(form);
    if (superseded.has(existing) && !dirty.has(form)) return;
    row.key =
      existing && !superseded.has(existing) ? existing : crypto.randomUUID();
    try {
      localStorage.setItem(storageKey(row.key), JSON.stringify(row));
      attach(form, row.key);
      dirty.delete(form);
      form.querySelector(".draft-failure")?.remove();
      notice("Draft saved", 3000, row.key);
    } catch {
      dirty.add(form);
      notice("Draft not saved · Browser storage unavailable", 0);
    }
  }
  function discard(form) {
    dirty.delete(form);
    const removed = remove(keyFor(form));
    ids.delete(form);
    conversations.delete(thread(form));
    if (removed !== false) notice();
  }
  function flushDrafts() {
    clearTimeout(pendingTimer);
    for (const form of [...dirty]) {
      if (form.isConnected) write(form);
      else dirty.delete(form);
    }
  }
  function changed(e) {
    const form = e.target.form;
    if (!form || !form.isConnected || !session || session.login || ending)
      return;
    if (!form.matches(".rename-task") && !thread(form) && !captureEditor(form))
      return;
    // Moving focus to the warning commits the text field and fires change.
    // Keep the warning until the user edits again or chooses a response.
    const warning = form.querySelector(".draft-failure");
    if (warning && e.type === "change") return;
    warning?.remove();
    dirty.add(form);
    notice("Saving…", 0);
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(flushDrafts, 350);
  }
  document.addEventListener("focusin", (e) => {
    if (
      e.target.matches(
        "input:not([type=password]):not([type=file]),textarea,select",
      )
    )
      lastField = e.target;
  });
  document.addEventListener("input", changed);
  document.addEventListener("change", changed);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushDrafts();
  });
  window.addEventListener("pagehide", flushDrafts, true);
  window.addEventListener("beforeunload", (e) => {
    flushDrafts();
    if (!ending && dirty.size) {
      e.preventDefault();
      e.returnValue = true;
    }
  });
  function protect(e) {
    if (e.target.closest(".draft-failure") || (e.type === "keydown" && (e.metaKey || e.ctrlKey) && ["a", "c", "x", "v", "z"].includes(e.key.toLowerCase()))) return;
    if (
      lastField?.form?.isConnected &&
      ids.has(lastField.form) &&
      !dirty.has(lastField.form) &&
      (e.key === "Escape" || e.target.closest("[data-a]"))
    )
      write(lastField.form);
    const button = e.target.closest("button");
    const cancel =
      e.type === "click" &&
      button?.closest("form") &&
      (button.dataset.a === "close" ||
        button.dataset.a === "closeActions" ||
        button.dataset.a === "cancelSchedule" ||
        button.name === "cancel" ||
        button.type === "reset" ||
        (button.closest(".rename-task") && button.type === "button"));
    if (cancel) {
      touchedForms.delete(button.form);
      return discard(button.form);
    }
    if (!dirty.size) return;
    flushDrafts();
    if (!dirty.size || button?.form) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const form = [...dirty].find(f => f.isConnected);
    if (!form) return;
    let warning = form.querySelector(".draft-failure");
    if (!warning) {
      warning = document.createElement("section");
      warning.className = "draft-failure stack";
      warning.setAttribute("role", "alert");
      warning.innerHTML = '<strong>Draft not saved</strong><span>Browser storage is unavailable. Keep editing or discard this draft before leaving.</span><div class="wrap"><button type="button" class="primary">Keep editing</button><button type="button" class="danger border">Discard draft</button></div>';
      const [stay, leave] = warning.querySelectorAll("button");
      const field = lastField?.form === form ? lastField : form.querySelector("textarea,input");
      stay.onclick = () => {
        warning.remove();
        field?.focus();
      };
      leave.onclick = () => {
        warning.remove();
        touchedForms.delete(form);
        discard(form);
        if (e.type === "click" && e.target.isConnected) e.target.closest("button, a, [data-a]")?.click();
        else if (e.key === "Escape" && e.target.isConnected)
          e.target.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
      };
      form.prepend(warning);
    }
    warning.querySelector("button").focus();
  }
  document.addEventListener("click", protect, true);
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" || e.metaKey || e.ctrlKey) protect(e);
    },
    true,
  );
  document.addEventListener(
    "submit",
    (e) => {
      flushDrafts();
      submitting = e.target;
      setTimeout(() => {
        if (submitting === e.target) submitting = null;
      }, 0);
    },
    true,
  );
  function onSave() {
    const form = submitting,
      key = form && keyFor(form);
    if (!form) return;
    submitting = null;
    notice("Saving…", 0);
    return () => {
      if (key && !form.isConnected) {
        const removed = remove(key);
        for (const [name, value] of conversations)
          if (value === key) conversations.delete(name);
        if (removed === false) {
          notice("Saved · Could not remove this draft", 0);
          return;
        }
      }
      if (!dirty.size && !failed && !queued) notice("Saved");
    };
  }
  function delivered(name) {
    const key = conversations.get(name);
    if (remove(key) && noticeDraft === key) notice();
    conversations.delete(name);
  }
  function list() {
    const rows = records().map((row) => {
      const preview =
        row.saved?.fields.find((f) => f.name === "title" && f.value)?.value ||
        row.rename?.value;
      const hint = row.task
        ? "VK-" + row.task
        : row.chat
          ? db.projects[row.chat.chatScope] || "Workspace"
          : row.page === "project" || row.saved?.route.startsWith("create:")
            ? db.projects[row.p]
            : "";
      return `<section class="draft-row bar"><div class="grow"><h2>${esc(preview || row.label)}</h2>
        <small>${esc([preview && row.label, hint, new Date(row.time).toLocaleString()].filter(Boolean).join(" · "))}</small></div>
        <div class="wrap">${btn("resumeLocal:" + row.key, "Resume", "", "border")}${btn("discardLocal:" + row.key, "Discard")}</div></section>`;
    });
    return (
      '<p class="muted">Recovery copies stay in this browser. Use Resume to continue or Discard to remove a copy.</p>' +
      (rows.join("") || empty("No unfinished edits in this browser.")) +
      (db.procedureDrafts?.length && !cannotEditBoard()
        ? "<h2>Private SOP drafts</h2>" + sopDrafts()
        : "")
    );
  }
  function resume(key) {
    const row = records().find((r) => r.key === key);
    if (!row) return toast("This draft is no longer available.");
    superseded.delete(key);
    const item =
      row.task &&
      db.tasks.find((t) => t.id === row.task && taskLinks.visibleTask(db, t));
    const directory =
      row.page === "settings" &&
      row.view === 8 &&
      ["board", "general", "agents", "scheduler", "queue-monitors"].includes(
        row.settings,
      );
    if (
      (row.task && !item) ||
      (row.page === "project" && !activeProject(row.p)) ||
      (row.page !== "task" &&
        (!Object.hasOwn(reloadViews, row.page) ||
          !Number.isInteger(row.view) ||
          row.view < 0 ||
          (!directory && row.view > reloadViews[row.page])))
    )
      return toast("This destination is unavailable.");
    if (item) {
      p = item.p;
      openTask(item.id);
      drawerExpanded = !!row.expanded;
      if (
        (Object.values(taskSections).includes(row.section) &&
          row.section !== "Chat" &&
          !(db.boardOnly && ["Run", "Git"].includes(row.section))) ||
        (row.section === "Workflow" && item.procedure)
      )
        taskSection = row.section;
      render();
    } else {
      if (activeProject(row.p)) p = row.p;
      if (row.page === "project") loadProjectView(p);
      if (directory) visitSettings(row.settings, "");
      else go(row.page, row.view);
    }
    let form;
    if (row.chat) {
      const c = row.chat;
      if (
        (c.chatScope !== -1 && !activeProject(c.chatScope)) ||
        (c.chatTask != null && c.chatTask !== item?.id) ||
        (c.roomOpen && (viewer() || browserBoard))
      )
        return toast("Conversation unavailable.");
      chatScope = c.chatScope;
      chatTask = c.chatTask;
      threadId = c.threadId;
      archivedChats = false;
      roomOpen = c.roomOpen;
      squadOpen = false;
      chatOpen = true;
      engine = "";
      if (
        (!roomOpen && threadId && !selectedChat()) ||
        row.name !== (roomOpen ? roomKey() : draftKey()) ||
        outgoing.has(row.name)
      ) {
        closeChat();
        return toast("Conversation unavailable.");
      }
      unsent.set(row.name, row.text);
      drawChat();
      form = dock.querySelector("form");
    } else if (
      row.name &&
      item &&
      !viewer() &&
      row.name === "comment/" + item.id
    ) {
      commentDrafts.set(item.id, row.text);
      render();
      form = app.querySelector("[data-form=comment]");
    } else if (row.rename && !cannotEditBoard()) {
      const t = db.tasks.find((t) => t.id === row.rename.task);
      const button = boardItemButton(row.rename.task);
      if (!button || !t || t.title !== row.rename.initial)
        return recoverText([
          { fields: [{ name: "Title", value: row.rename.value }] },
        ]);
      renameInline(button, t, row.rename);
      form = app.querySelector(".rename-task");
    } else if (row.saved) {
      try {
        form = reopenEditor(row.saved);
        if (!form || !fillDraft(form, row.saved))
          return recoverText([row.saved]);
      } catch {
        return recoverText([row.saved]);
      }
    }
    if (!form) return toast("This editor is unavailable.");
    const parent = form.closest("details");
    if (parent) parent.open = true;
    attach(form, key);
    place(form, row.pos);
    notice("Draft restored");
  }
  function discardLocal(key) {
    const row = records().find((r) => r.key === key);
    if (!row) return;
    superseded.delete(key);
    if (!remove(key)) return;
    if (row.name && conversations.get(row.name) === key) {
      if (row.chat) unsent.delete(row.name);
      else commentDrafts.delete(row.task);
      conversations.delete(row.name);
    }
    render();
    offerUndo("Draft discarded", () => {
      localStorage.setItem(storageKey(key), JSON.stringify(row));
      render();
    });
  }
  return {
    notices,
    list,
    resume,
    discardLocal,
    records,
    clearAccount,
    attach,
    keyFor,
    position,
    place,
    notice,
    discard,
    onSave,
    delivered,
    flushChat() {
      const form = dock.querySelector("form");
      if (dirty.has(form)) write(form);
    },
    conversations,
  };
})();
