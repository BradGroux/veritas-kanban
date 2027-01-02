const roomApi = (data) =>
  api("room", { ...data, workspace: session.workspace });
// Board messages are shared. Private helpers never receive their contents.
let roomOpen = false,
  chatTask = null,
  roomView,
  summaryRequest = 0;
const outgoing = new Map();
const chatPositions = new Map();
const conversationKey = () =>
  [session.workspace, session.accounts[me].id, chatScope].join("/");
const roomKey = () => conversationKey() + "/" + (chatTask ?? "all") + "/team";
function scopeOfPage() {
  return page === "project" ? p : page === "task" ? task().p : -1;
}
function roomCount(project, linked = page === "task" ? task()?.id : null) {
  if (linked != null) return session.taskUnread?.[linked] || 0;
  return session.roomUnread?.[project] || 0;
}
function badge(n) {
  return n
    ? '<b class="chat-unread" aria-label="' +
        n +
        ' unread">' +
        (n > 99 ? "99+" : n) +
        "</b>"
    : "";
}
function updateBadges() {
  for (const el of document.querySelectorAll(".chat-launch,.room-choice")) {
    el.querySelector(".chat-unread")?.remove();
    el.insertAdjacentHTML(
      "beforeend",
      badge(
        roomCount(
          el.classList.contains("room-choice") ? chatScope : scopeOfPage(),
          el.classList.contains("room-choice") ? chatTask : undefined,
        ),
      ),
    );
  }
}
// One name for each kind of chat. A personal board only has Ask AI.
const roomName = () => (chatTask === null ? "Team chat" : "Task chat");
const chatTitle = () => (browserBoard ? "Ask AI" : "Chat");
function roomChoice() {
  if (browserBoard) return "";
  return `<div class="chat-modes" role="group" aria-label="Conversation type">
    <button data-a="privateChat" aria-pressed="${!roomOpen}">Ask AI</button>
    <button data-a="room" class="room-choice" aria-pressed="${roomOpen}">${roomName()}${badge(roomCount(chatScope, chatTask))}</button>
  </div>`;
}
function taskChip() {
  if (chatTask === null) return "";
  const t = db.tasks.find(
    (t) =>
      t.id === chatTask && t.p === chatScope && taskLinks.visibleTask(db, t),
  );
  return (
    '<div class="row chat-link">' +
    (t
      ? btn(
          "linkedChatTask:" + t.id,
          `<span>VK-${t.id} · ${esc(t.title)}</span><small class="${t.block && t.s !== 3 ? "danger" : "muted"}">${esc(taskStep(t))}</small>`,
          "",
          "grow blue",
        )
      : "Linked task unavailable") +
    (roomOpen || !threadId ? ib("clearChatTask", "Detach task", "X") : "") +
    "</div>"
  );
}
function roomAction(a, n) {
  if (a === "linkedChatTask") {
    const t = db.tasks.find(
      (t) => t.id === n && t.p === chatScope && taskLinks.visibleTask(db, t),
    );
    if (!t) return toast("Task unavailable.");
    if (screens.length || document.querySelector("#actions form"))
      return toast("Finish editing before opening the task.");
    minimizeChat();
    return openTask(n);
  }
  if (a === "clearChatTask") {
    if (roomOpen && outgoing.has(roomKey())) return;
    const key = roomOpen ? roomKey() : draftKey(),
      text = unsent.get(key);
    chatTask = null;
    threadId = null;
    const destination = roomOpen ? roomKey() : draftKey();
    if (!roomOpen && text && !unsent.get(destination) && !outgoing.has(key)) {
      unsent.set(destination, text);
      unsent.delete(key);
    }
    return drawChat();
  }
  if (a === "retryMessage") return sendRoom(true);
  if (a === "olderMessages") return loadRoom(roomView, true);
  if (a === "room" && browserBoard) return;
  engine = "";
  roomOpen = a === "room";
  drawChat();
}
function drawRoom() {
  const project = chatScope,
    name = project === -1 ? "Workspace" : db.projects[project];
  const key = roomKey();
  const view = (roomView = {
    key,
    project,
    task: chatTask,
    messages: [],
    read: 0,
  });
  dock.innerHTML = `<section class="chat-panel" aria-label="${roomName()}">
 <div class="row chat-head">${I("MessageSquare")}<b class="grow">Chat</b>${ib("chatMini", "Minimize chat", "Minus")}${ib("chatClose", "Close chat", "X")}</div>
 ${roomChoice()}
 <div class="chat-meta"><b>${esc(name)}</b><small>Visible to all workspace members</small></div>
 ${taskChip()}
 ${codingWork()}
 <div class="chat-log" role="log"></div>
 <small role="status" class="room-status"></small>
 ${viewer() ? '<p class="muted">View only</p>' : `<form data-form="room"><textarea rows="1" aria-label="Team message" maxlength="10000" placeholder="${view.task == null ? "Message the team…" : "Message VK-" + view.task + "…"}" required>${esc(unsent.get(key) || "")}</textarea><div class="row"><small class="grow">${roomName()}</small><button aria-label="Send" title="Send" class="primary icon">${I("ArrowUp")}</button></div></form>`}
 </section>`;
  const input = dock.querySelector("textarea");
  if (input) {
    input.oninput = () => {
      unsent.set(key, input.value);
      input.style.height = "auto";
      input.style.height = input.scrollHeight + "px";
      input.form.querySelector("button").disabled = !input.value.trim();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        input.form.requestSubmit();
      }
    };
    input.oninput();
    input.focus({ preventScroll: true });
  } else dock.querySelector(".room-choice").focus();
  showDelivery(view);
  loadRoom(view);
}
function currentRoom(view) {
  return !!view && view === roomView && roomOpen && chatOpen && !ending;
}
function showDelivery(view) {
  if (!currentRoom(view)) return;
  const request = outgoing.get(view.key),
    input = dock.querySelector("textarea");
  if (!input) return;
  input.readOnly = !!request;
  input.form.querySelector("button").disabled =
    !!request || !input.value.trim();
  const status = dock.querySelector(".room-status");
  status.textContent = request ? request.error || "Sending…" : "";
  if (request?.error)
    status.insertAdjacentHTML(
      "beforeend",
      btn("retryMessage", "Retry", "", "border"),
    );
}
function confirmDelivery(key, entry) {
  if (outgoing.get(key) !== entry) return false;
  outgoing.delete(key);
  draftShelf.delivered(key);
  unsent.delete(key);
  if (currentRoom(roomView) && roomView.key === key) {
    const input = dock.querySelector("textarea");
    if (input) {
      input.value = "";
      input.oninput();
      showDelivery(roomView);
    }
  }
  return true;
}
async function sendRoom(retry = false) {
  const view = roomView;
  if (!currentRoom(view) || viewer()) return;
  let entry = outgoing.get(view.key);
  if (retry ? !entry?.error : !!entry) return;
  const body = unsent.get(view.key)?.trim();
  if (!body) return;
  entry ??= {
    payload: {
      action: "send",
      project: view.project,
      task: view.task,
      body,
      request: crypto.randomUUID(),
    },
  };
  outgoing.set(view.key, entry);
  entry.error = "";
  showDelivery(view);
  try {
    await roomApi(entry.payload);
    if (
      confirmDelivery(view.key, entry) &&
      currentRoom(roomView) &&
      roomView.key === view.key
    )
      loadRoom(roomView);
  } catch (e) {
    if (outgoing.get(view.key) !== entry) return;
    if (e.status && e.status < 500 && e.status !== 429) {
      outgoing.delete(view.key);
      if (currentRoom(roomView) && roomView.key === view.key) {
        showDelivery(roomView);
        dock.querySelector(".room-status").textContent = e.message;
      }
    } else {
      entry.error = "Delivery unconfirmed. ";
      if (roomView?.key === view.key) showDelivery(roomView);
    }
  }
}
async function roomChanged() {
  if (browserBoard || ending) return;
  if (currentRoom(roomView)) loadRoom(roomView);
  const stamp = ++summaryRequest;
  try {
    const data = await roomApi({ action: "summary" });
    if (stamp !== summaryRequest || ending) return;
    session.roomUnread = data.unread;
    session.taskUnread = data.threads;
    updateBadges();
  } catch {}
}
async function loadRoom(view, older = false) {
  if (!currentRoom(view)) return;
  if (view.loading) {
    if (!older) view.again = true;
    else if (view.loading !== "older") view.olderRequested = true;
    return;
  }
  view.loading = older ? "older" : "latest";
  const log = dock.querySelector(".chat-log");
  try {
    const before = older ? view.messages[0]?.seq : undefined;
    const result = await roomApi({
      action: "list",
      project: view.project,
      task: view.task,
      before,
    });
    if (!currentRoom(view)) return;
    const position = !view.messages.length && chatPositions.get(view.key);
    const anchor = position?.first ?? (!view.messages.length && result.firstUnread);
    while (
      anchor &&
      result.more &&
      result.messages.length &&
      anchor < result.messages[0].seq
    ) {
      const earlier = await roomApi({
        action: "list",
        project: view.project,
        task: view.task,
        before: result.messages[0].seq,
      });
      if (!currentRoom(view)) return;
      result.messages.unshift(...earlier.messages);
      result.more = earlier.more;
    }
    if (position && result.messages[0]?.seq < position.first) {
      result.messages = result.messages.filter(
        (row) => row.seq >= position.first,
      );
      result.more = true;
    }
    const sent = outgoing.get(view.key);
    if (sent && result.messages.some((m) => m.request === sent.payload.request))
      confirmDelivery(view.key, sent);
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 36;
    const height = log.scrollHeight,
      top = log.scrollTop;
    const initial = !view.messages.length;
    const bySeq = new Map(view.messages.map((row) => [row.seq, row]));
    for (const row of result.messages) bySeq.set(row.seq, row);
    if (initial || older) view.more = result.more;
    if (
      !older &&
      !initial &&
      result.more &&
      !result.messages.some((row) =>
        view.messages.some((old) => old.seq === row.seq),
      )
    ) {
      bySeq.clear();
      for (const row of result.messages) bySeq.set(row.seq, row);
      view.more = true;
    }
    view.messages = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
    const html =
      (view.more
        ? btn("olderMessages", "Earlier messages", "", "border")
        : "") +
        view.messages
          .map(
            (m) =>
              '<article class="turn ' +
              (!m.agent && m.actor === session.accounts[me].id ? "mine-turn" : "") +
              '"><small>' +
              esc(m.agent ? m.agent + " · agent for " + m.name : m.name) +
              " · " +
              esc(new Date(m.at).toLocaleString()) +
              "</small>" +
              (m.task && view.task == null
                ? btn(
                    "linkedChatTask:" + m.task.id,
                    "VK-" + m.task.id + " · " + esc(m.task.title),
                    "",
                    "blue",
                  )
                : "") +
              "<p>" +
              esc(m.body) +
              "</p></article>",
          )
          .join("") || '<p class="muted">No board messages yet.</p>';
    if (html !== view.html) {
      log.innerHTML = html;
      view.html = html;
      if (older) log.scrollTop = top + log.scrollHeight - height;
      else if (initial) {
        const unread = view.messages.findIndex(m => m.seq === result.firstUnread);
        if (position) log.scrollTop = position.top;
        else if (unread >= 0) {
          const row = log.querySelectorAll("article")[unread];
          log.scrollTop += row.getBoundingClientRect().top - log.getBoundingClientRect().top;
        } else log.scrollTop = log.scrollHeight;
      }
      else if (atEnd) log.scrollTop = log.scrollHeight;
    }
    const latest = view.messages.at(-1)?.seq;
    async function mark() {
      if (
        !latest ||
        !currentRoom(view) ||
        latest <= view.read ||
        document.hidden ||
        log.scrollHeight - log.scrollTop - log.clientHeight > 36
      )
        return;
      view.read = latest;
      try {
        const data = await roomApi({
          action: "read",
          project: view.project,
          task: view.task,
          seq: latest,
        });
        if (currentRoom(view) && view.read === latest) {
          summaryRequest++;
          session.roomUnread = data.unread;
          session.taskUnread = data.threads;
          updateBadges();
        }
      } catch {
        if (view.read === latest) view.read = 0;
      }
    }
    log.onscroll = () => {
      if (!currentRoom(view)) return;
      if (log.scrollHeight - log.scrollTop - log.clientHeight > 36)
        chatPositions.set(view.key, {
          top: log.scrollTop,
          first: view.messages[0]?.seq,
        });
      else chatPositions.delete(view.key);
      mark();
    };
    await mark();
  } catch (e) {
    if (currentRoom(view)) {
      if (older && (e instanceof TypeError || e.status >= 500 || e.status === 429)) {
        const retry = log.querySelector("[data-a=olderMessages]");
        if (retry) {
          retry.textContent = "Retry earlier messages";
          return;
        }
      }
      if ([401, 403, 404].includes(e.status)) {
        const form = dock.querySelector("[data-form=room]");
        if (form) form.remove();
      }
      log.onscroll = null;
      view.messages = [];
      view.html = null;
      log.textContent =
        e.status === 404 ? "Conversation unavailable." : "Reconnecting…";
    }
  } finally {
    view.loading = false;
    const fetchOlder = view.olderRequested && view.more && view.messages.length;
    view.olderRequested = false;
    if (fetchOlder) {
      loadRoom(view, true);
    } else if (view.again) {
      view.again = false;
      loadRoom(view);
    }
  }
}
