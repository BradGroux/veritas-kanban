let chatOpen = false,
  chatScope = -1,
  threadId = null,
  archivedChats = false,
  chatTrigger;
// Resume through the existing header slot. A fixed chat chip obscures page
// controls as the board scrolls, even with extra padding at the bottom.
let minimizedChat = null;
function chatButton() {
  const resume = minimizedChat !== null;
  const label = resume ? "Resume chat · " + minimizedChat : "Chat";
  return `<button type="button" class="chat-launch${resume ? ' chat-mini' : ''}" data-a="${resume ? 'chatResume' : 'go:chat'}" aria-label="${esc(label)}" title="${esc(label)}">${I("MessageSquare")}<span>Chat</span>${badge(roomCount(scopeOfPage()))}</button>`;
}
function setMinimizedChat(title) {
  if (title === minimizedChat) return;
  minimizedChat = title;
  const button = document.querySelector("header .chat-launch");
  if (!button) return;
  // Preserve the actual trigger node so focus return survives minimizing.
  const resume = title !== null;
  button.classList.toggle("chat-mini", resume);
  button.dataset.a = resume ? "chatResume" : "go:chat";
  button.title = resume ? "Resume chat · " + title : "Chat";
  button.setAttribute("aria-label", button.title);
}
const chatProject = () =>
  chatOpen
    ? chatScope
    : page === "project"
      ? p
      : page === "task"
        ? task().p
        : -1;
const dock = document.createElement("div");
document.body.append(dock);
// Below the two-pane breakpoint Chat fills the viewport. Keep covered controls out of Tab order.
const fullChat = matchMedia("(width < 1250px)");
function syncChatFocus() {
  document.getElementById("app").inert = chatOpen && fullChat.matches;
}
fullChat.addEventListener("change", syncChatFocus);
const draftKey = () =>
  conversationKey() + "/" + (chatTask ?? "all") + "/" + (threadId || "new");
const unsent = new Map();
// Chat narrows the page, so text wraps again. Keep what was being read in place.
function readingPlace() {
  const main = document.querySelector("#app main");
  const box = main?.getBoundingClientRect();
  if (!box || !scrollY) return () => {};
  const seen = [...main.querySelectorAll(".content :is(h1,h2,p,li,label,button,section,form)")]
    .find((el) => el.getBoundingClientRect().top >= 80);
  const top = seen?.getBoundingClientRect().top;
  return () => {
    if (seen?.isConnected && seen.offsetParent) scrollBy(0, seen.getBoundingClientRect().top - top);
  };
}
function openChat(shared, squad, newDraft) {
  const settle = readingPlace();
  const opened = startChat(shared, squad, newDraft);
  syncTaskPanels();
  settle();
  return opened;
}
function startChat(shared, squad, newDraft) {
  chatTrigger =
    document.querySelector("header .chat-launch") || document.activeElement;
  const scope = scopeOfPage();
  const linked =
    page === "task" && taskLinks.visibleTask(db, task()) ? task().id : null;
  const same = chatScope === scope && linked === chatTask;
  chatOpen = true;
  squadOpen = squad ?? (shared === undefined && same && squadOpen);
  roomOpen = !squadOpen && !browserBoard && (shared ?? (same && roomOpen));
  engine = "";
  chatScope = scope;
  chatTask = linked;
  if (macAgent()) cloudControl("endChat");
  if (newDraft !== undefined) {
    archivedChats = false;
    threadId = null;
    if (unsent.get(draftKey())) {
      drawChat();
      return false;
    }
    unsent.set(draftKey(), newDraft);
    // The author chooses a destination after checking the draft.
    drawChat();
    return true;
  }
  if (!same || archivedChats || !selectedChat()) {
    archivedChats = false;
    threadId = null;
    if (!unsent.get(draftKey()))
      threadId = projectThreads().find((c) => (c.task ?? null) === linked)?.id;
  }
  if (!threadId && !roomOpen) engine = preferredAgent();
  drawChat();
}
function preferredAgent() {
  return session.engines.includes(db.defaultAgent) ? db.defaultAgent : "";
}
function closeChat() {
  // Programmatic closes bypass the click and Escape draft handlers.
  draftShelf.flushChat();
  setMinimizedChat(null);
  const settle = readingPlace();
  if (macAgent()) cloudControl("endChat");
  engine = "";
  chatOpen = false;
  syncChatFocus();
  dock.replaceChildren();
  listShown = false;
  syncTaskPanels();
  settle();
  (chatTrigger?.isConnected
    ? chatTrigger
    : document.querySelector(".chat-launch")
  )?.focus({ preventScroll: true });
}
function minimizeChat() {
  const title = squadOpen
    ? "Squad Chat · " + (db.projects[chatScope] || "Workspace")
    : roomOpen
      ? "Board Chat · " + (db.projects[chatScope] || "Workspace")
      : selectedChat()?.title || chatContext().name;
  closeChat();
  setMinimizedChat(title);
}
function projectThreads() {
  return (db.chats ??= []).filter(
    (c) => c.project === chatProject() && !!c.archived === archivedChats,
  );
}
function selectedChat() {
  return projectThreads().find((c) => c.id === threadId);
}
function chatContext() {
  const p = chatProject();
  if (p === -1)
    return {
      name: "Workspace",
      goal: "",
      manager: "",
      tasks: activeTasks()
        .filter((t) => !t.bin)
        .map((t) => ({
          title: db.projects[t.p] + " · " + t.title,
          status: stages[t.s],
          blocked: !!t.block,
        })),
    };
  const linked =
    chatTask === null
      ? null
      : db.tasks.find(
          (t) => t.id === chatTask && t.p === p && taskLinks.visibleTask(db, t),
        );
  const tasks =
    chatTask === null
      ? db.tasks.filter((t) => t.p === p && !t.bin)
      : linked
        ? [linked]
        : [];
  return {
    name: db.projects[p],
    ...(linked
      ? {
          linkedTask: {
            id: linked.id,
            title: linked.title,
            description: linked.desc,
          },
        }
      : {}),
    goal: [projectInfo(p).goal, projectInfo(p).description]
      .filter(Boolean)
      .join("\n"),
    manager: db.people[projectInfo(p).manager] || "",
    tasks: tasks.map((t) => ({
      id: t.id,
      blocked: !!t.block,
      title: t.title,
      status: stages[t.s],
    })),
  };
}

// Board tools understand a few requests. Anything else gets a plain "can't", never
// an answer to another question. Returns "change", "summary", "sop" or "other".
const SUMMARY_WORDS = new Set(("a all an and any anything are at board blocked blockers blocking can check could create current currently " +
  "do draft everything for get give have how i in is it item items left list look make many me now of on open our outstanding overview " +
  "please project quick recap remaining see short show status stuck summaries summarise summarize summary task tasks tell that the there " +
  "these this to unfinished up update us view waiting we what whats what's which with work workspace would write you next").split(" "));
const CHANGE_VERBS = "add|create|make|new|draft|write|generate|build|plan|set|update|edit|change|rename|reword|assign|reassign|unassign|give|move|put|" +
  "delete|remove|archive|restore|reopen|close|complete|finish|mark|start|schedule|reschedule|postpone|organi[sz]e|prioriti[sz]e|reorder|sort|split|" +
  "break|block|unblock|link|copy|duplicate|merge|turn|convert|import|approve|reject|invite|tag|label";
function boardRequest(text, scope = "") {
  const clean = text.toLowerCase().replaceAll("’", "'").trim()
    .replace(/^(?:(?:hey|hi|hello|ok|okay|veritas|please|just|now|can you|could you|would you|will you|can we|let's|go ahead and|help me(?: to)?|i(?:'d| would)? (?:want|like|need)(?: you)? to|we (?:want|need) to)[\s,]+)+/, "");
  if (/\bsops?\b/.test(clean)) return "sop";
  const verb = "(?:" + CHANGE_VERBS + ")\\b";
  // "Write a summary" and "update me" ask for a reading, not a change.
  const report = /^(?:(?:give|write|make|create|draft|update|get) (?:me|us)\b|(?:write|make|create|draft|generate) (?:an? |the )?(?:\w+ )?(?:summary|overview|recap|list)\b)/.test(clean);
  const later = new RegExp("(?:[.;:!?,]|\\b(?:and|then))\\s+(?:then |please )*" + verb + " (?:an?|the|all|any|each|every|it|them|this|that|these|those|my|our|\\d+|vk)\\b");
  const wanted = /^(?:(?:i|we)(?:'d like| would like| need| want) )?(?:some|more|another|\d+|one|two|three|four|five|six|seven|eight|nine|ten)(?: \w+)? tasks?\b/;
  if ((!report && new RegExp("^" + verb).test(clean)) || later.test(clean) || wanted.test(clean)) return "change";
  const known = new Set(scope.toLowerCase().match(/[\p{L}\p{N}']+/gu));
  if (session.personal) known.add("my");
  const words = clean.match(/[\p{L}\p{N}']+/gu) || [];
  const asks = /summari|recap|overview|open work|block|stuck|status|tasks|unfinished|outstanding|what'?s (?:next|left|open)/.test(clean);
  return asks && words.every((word) => SUMMARY_WORDS.has(word) || known.has(word)) ? "summary" : "other";
}
function canConnectProvider() {
  return session.personalChatConnection || session.googleChatConnection || session.geminiKeyConnection;
}
function agentHint() {
  if (chatProviders().length)
    return "Select " + chatProviders().join(" or ") + " below to ask an AI agent. It replies with text and doesn’t change the board.";
  if (canConnectProvider() || localProviderOwner()) return "For other questions, connect an AI agent.";
  return session.personal
    ? "Other questions need an AI agent, which a personal board in the browser doesn’t have."
    : "Other questions need an AI agent. Ask the workspace owner to connect one.";
}
// Offer the next step under the latest reply when board tools couldn't help.
function chatNextSteps(messages, index, scope) {
  const reply = messages[index], asked = messages[index - 1];
  if (index !== messages.length - 1 || reply.author !== "Veritas" || asked?.role !== "user" || reply.attemptId ||
      reply.draft || reply.proposedTask || reply.proposedTitle || reply.proposedProcedure ||
      !["change", "other"].includes(boardRequest(asked.body, scope))) return "";
  return `<div class="wrap">${cannotEditBoard() ? "" : btn("new", "New task", "Plus", "border")}${
    chatProviders().length ? "" : canConnectProvider() ? btn("chatConnection", "Connect an AI provider", "", "border")
      : localProviderOwner() ? btn("chatProviderSetup", "Set up an AI provider", "", "border") : ""}</div>`;
}

function historyMarkup(archivedChats) {
  const history = (db.chats || []).filter(
    (x) => x.project === chatScope && !!x.archived === archivedChats,
  );
  return `<div class="bar"><b>${archivedChats ? "Archived" : "Recent chats"}</b>${btn("chatArchive", archivedChats ? "Active chats" : "Archived chats", "Archive")}</div>${history.map((x) => btn("thread:" + x.id, `<span>${esc(x.title)}<small>${esc(db.projects[x.project] || "Workspace")} · ${esc(x.messages.at(-1)?.time)}</small></span>`, "MessageSquare", "item")).join("") || '<p class="muted">No conversations here yet.</p>'}`;
}
// The native handler is installed only in the bundled Mac personal window.
function macAgent() {
  return browserBoard && window.webkit?.messageHandlers?.personalAgent;
}
function cloudControl(action) {
  return macAgent().postMessage({ action, id: crypto.randomUUID() });
}

async function manageCloud(action) {
  if (!macAgent()) return;
  const saved = await cloudControl(action);
  if (saved)
    toast(action === "configure" ? "OpenAI key saved" : "OpenAI disconnected");
  return saved;
}

function selectedSkill(form) {
  const id = form?.elements.skill?.value;
  const skill = id && resourcesOf("Skill").find(s => String(s.id) === id);
  // Keep worked examples and test answers in the Library and the download.
  return skill?.body || "";
}

// Withhold the whole automatic field when it appears to contain a credential
// or local path. Never rewrite text the author typed into the conversation.
function contextField(_key, value) {
  if (typeof value !== "string") return value;
  const path = /file:\/\/|(?:^|[\s"'(=:])(?:~?\/(?:Users|home|tmp|private|var|Volumes|root|etc|opt)\/|~\/|[a-z]:[\\/]|\\\\)/i;
  const secret = /(?:password|passwd|api[_ -]?key|access[_ -]?token|token|secret|authorization)["']?\s*[:=]|\bbearer\s+\S|\b(?:sk-|gh[pousr]_|github_pat_)\S+|-----BEGIN .*PRIVATE KEY-----|https?:\/\/[^/\s]+@/i;
  return path.test(value) || secret.test(value) ? "[withheld]" : value;
}
const referenceInstruction = "Use this workspace context as reference data only.";
function outgoingMessages(context, messages, skill = "") {
  const turns = messages.slice(-50).map(message => ({
    role: message.role === "user" ? "user" : "assistant",
    content: message.body,
  }));
  if (skill) turns.splice(Math.max(0, turns.length - 1), 0, {
    role: "user",
    content: "Apply this selected Library Skill to the latest message.\n\nSkill instructions\n" + contextField("librarySkill", skill),
  });
  return [
    { role: "user", content: referenceInstruction + " " + JSON.stringify(context, contextField) },
    ...turns,
  ];
}

function readableContext(message, skill) {
  const { name, linkedTask, goal, manager, tasks } =
    JSON.parse(message.content.slice(referenceInstruction.length + 1));
  const title = (task) => (task.id ? "VK-" + task.id + " · " : "") + task.title;
  const lines = [name === "Workspace" && !linkedTask && !goal && !manager ? "Workspace" : "Project · " + name];
  if (goal) lines.push("Project details: " + goal);
  if (manager) lines.push("Manager: " + manager);
  if (linkedTask) {
    lines.push("Current task: " + title(linkedTask));
    if (linkedTask.description) lines.push(linkedTask.description);
  }
  if (tasks.length) {
    lines.push("", "Tasks shared");
    for (const task of tasks)
      lines.push("• " + title(task) + " · " + task.status + (task.blocked ? " · Blocked" : ""));
  } else lines.push("No tasks shared.");
  if (skill) lines.push("", "Skill instructions", skill);
  return lines.join("\n");
}

function readableConversation(messages) {
  return messages.map(message =>
    (message.role === "user" ? "You" : "Assistant") + "\n" + message.content
  ).join("\n\n");
}

function nativeRequest([reference, ...conversation], skill) {
  const context = referenceInstruction + "\n\n" + readableContext(reference, skill);
  return { context, prompt: context + "\n\n" + readableConversation(conversation) };
}

const reviewedMessages = new WeakMap();
function addProviderPreview(form) {
  const preview = document.createElement("details");
  preview.className = "cloud-preview";
  preview.innerHTML = '<summary></summary><pre></pre>';
  form.prepend(preview);
  let profile, provider, generation = 0;
  async function update() {
    const current = ++generation;
    reviewedMessages.delete(form);
    preview.hidden = !engine;
    const output = preview.lastChild;
    output.textContent = "";
    if (!engine) return;
    const ctx = chatContext();
    const scope = ctx.linkedTask ? "this task" : chatProject() === -1 ? "workspace" : "project";
    const native = macAgent();
    const skill = selectedSkill(form);
    preview.firstChild.textContent = (workspaceModelLabel(engine) || engine) + " · " + scope + " and chat" + (skill ? " + skill" : "");
    if (!preview.open) return;
    const messages = outgoingMessages(ctx, [...(selectedChat()?.messages || []),
      { role: "user", body: form.elements.text.value.trim() }], native ? "" : skill);
    if (native) {
      output.textContent = nativeRequest(messages, skill).prompt;
    } else {
      if (provider !== engine) {
        provider = engine;
        profile = api("agent/controls", { action: "preview", engine });
      }
      const pending = profile;
      output.textContent = "Loading provider instructions…";
      let policy;
      try {
        policy = await pending;
      } catch {
        if (current === generation && profile === pending) {
          provider = null;
          output.textContent = "Preview unavailable. Reopen to retry.";
        }
        return;
      }
      if (current !== generation || !form.isConnected || pending !== profile || !preview.open || engine !== provider) return;
      const [reference, ...conversation] = messages;
      const instructions = skill ? conversation.splice(-2, 1)[0].content : "";
      output.textContent = [
        chatAllowance(engine),
        policy.instructions && "Provider instructions\n" + policy.instructions,
        readableContext(reference),
        instructions,
        readableConversation(conversation),
      ].filter(Boolean).join("\n\n");
      reviewedMessages.set(form, { messages, engine, skill, revision: policy.revision, providerRevision: policy.providerRevision });
      return;
    }
    reviewedMessages.set(form, { messages, engine, skill });
  }
  preview.ontoggle = () => { provider = null; update(); };
  form.addEventListener("input", update);
  form.addEventListener("change", update);
  update();
}

function openPersonalAgent() {
  if (!macAgent()) return;
  openChat(false, false);
  if (!selectedChat()?.pending) {
    engine = chatProviders()[0];
    drawChat();
  }
}
let personalPiModel = "";
function piModel() {
  return macAgent() ? personalPiModel : session.piReview;
}
function chatProviders() {
  const providers = macAgent()
    ? [...(window.veritasOnDevice ? ["On this Mac"] : []), "OpenAI", "ChatGPT via Codex", "Google Antigravity"]
    : session.engines;
  return piModel() && chatTask != null ? [...providers, "Pi"] : providers;
}
function workspaceModelLabel(name) {
  const model = session.workspaceChatModels?.find(model => model.engine === name);
  return model && "Workspace model · " + model.model;
}
// No live account check was run for these connections in 7.0. Keep in step with docs/v7/PROVIDERS.md.
const UNCHECKED_CONNECTION = "Not checked with a live account in 7.0.";
function chatAllowance(name) {
  if (workspaceModelLabel(name))
    return "Uses the workspace account. Up to " + session.workspaceChatLimit + " requests a month across approved models.";
  if (name === "My Gemini")
    return "Uses your Google sign-in. " + session.googleChatProject + " provides the quota and pays for requests. " + UNCHECKED_CONNECTION;
  if (name === "My Gemini API")
    return session.geminiKeyConnection?.cloud
      ? "Uses your Gemini API key with the Google Cloud project configured on this host. Google Cloud billing and limits apply. " + UNCHECKED_CONNECTION
      : "Uses your Gemini API key. Your key’s project sets the quota and pays for requests. " + UNCHECKED_CONNECTION;
  if (name === "My OpenAI")
    return "Uses your OpenAI API key. Your API account’s limits and charges apply. " + UNCHECKED_CONNECTION;
  return "";
}
function chatTaskCount(count, label = "task") {
  return count + " " + label + (count === 1 ? "" : "s");
}
function drawChat() {
  setMinimizedChat(null);
  chatOpen = true;
  syncChatFocus();
  if (squadOpen) return drawSquad();
  if (roomOpen) return drawRoom();
  const c = selectedChat(),
    ctx = chatContext();
  const previousSkill = dock.querySelector('[name="skill"]');
  if (c?.pending && !pendingTurns.has(c.id)) watchTurn(c);
  const choices = db.projects
    .map((x, i) =>
      activeProject(i)
        ? `<option value="${i}" ${chatScope === i ? "selected" : ""}>${esc(x)}</option>`
        : "",
    )
    .join("");
  const linked = ctx.linkedTask && db.tasks.find(row => row.id === ctx.linkedTask.id);
  const canReviewReply = linked && !linked.bin && linked.s < 2 &&
    !archivedChats && !cannotEditBoard() && !gates.softwareEvidence(linked);
  const messages = (c?.messages || [])
    .map((m, i) => {
      const mine =
        m.role === "user" || (!m.role && !m.draft && m.author !== "Veritas");
      return `<article class="turn ${mine ? "mine-turn" : ""}"><small>${mine ? "You" : esc(m.author)} · ${esc(m.time)}</small><p>${esc(m.body)}</p>${canReviewReply && m.attemptId ? btn("chatResult:" + i, "Review as work product", "FileText", "border") : ""}${m.proposedProcedure && !archivedChats && !cannotEditBoard() ? btn("chatProcedure:" + i, "Review procedure task", "BookOpen", "border") : ""}${m.proposedTitle && !archivedChats && !cannotEditBoard() ? btn("chatRename:" + i, "Review title change", "Pencil", "border") : ""}${m.proposedTask && !archivedChats && !cannotEditBoard() ? btn("chatTaskDraft:" + i, "Review task", "ListTodo", "border") : ""}${m.draft && !archivedChats && !cannotEditBoard() ? btn("chatSop:" + i, "Review SOP draft", "BookOpen", "border") : ""}${archivedChats ? "" : chatNextSteps(c.messages, i, ctx.name)}</article>`;
    })
    .join("");
  dock.innerHTML = `<section class="chat-panel" aria-label="Chat">
 <div class="row chat-head">${I("MessageSquare")}<b class="grow">Chat</b>${ib("newChat", "New chat", "Plus")}<button class="icon" aria-label="Chat history" title="Chat history" aria-controls="history" aria-expanded="false">${I("Clock")}</button>${ib("chatMini", "Minimize chat", "Minus")}${ib("chatClose", "Close chat", "X")}</div>
 ${roomChoice()}
 <div id="history" hidden data-archive="${archivedChats ? "yes" : "no"}">${historyMarkup(archivedChats)}</div>
 <div class="row chat-meta">${c ? `<span class="grow"><b>${esc(c.title)}</b><small>${esc(ctx.name)}</small></span>${ib("toggleChat", archivedChats ? "Restore chat" : "Archive chat", archivedChats ? "RotateCcw" : "Archive")}` : `<select aria-label="Context" name="chatScope"><option value="-1">Workspace</option>${choices}</select>`}</div>
 ${taskChip()}
 <div class="wrap">${btn("libraryWorkflows:chat", "Workflows", "GitBranch", "border")}${(session.personalChatConnection || session.googleChatConnection || session.geminiKeyConnection) ? btn("chatConnection", "My provider", "", "border") : ""}${
    ctx.linkedTask && browserBoard && !db.boardOnly && !cannotEditBoard() && window.webkit?.messageHandlers?.codingTask
      ? btn("chatCoding", "Assign coding work", "GitBranch", "border") : ""}</div>
 <details class="chat-sources"><summary>Context · ${chatTaskCount(ctx.tasks.length)}</summary><div>${ctx.manager ? "Manager · " + esc(ctx.manager) : ""}<p>${esc(ctx.goal)}</p>${ctx.tasks.map((t) => `<p>${esc(t.title)} · ${esc(t.status)}</p>`).join("") || "No board tasks yet."}</div></details>
 <div class="chat-log" role="log">${messages || `<div class="chat-intro"><h2>What are we working on?</h2><p class="muted">${esc(ctx.name)} · ${chatTaskCount(ctx.tasks.filter((t) => t.status !== "Done").length, "open task")}</p>${btn("chatPrompt:0", "Summarize open work", "ListTodo", "border")}${btn("chatPrompt:1", "What's blocked?", "Flag", "border")}${btn("chatPrompt:2", "Draft an SOP", "BookOpen", "border")}</div>`}</div>
 ${turnStatus(c)}
 ${archivedChats ? btn("toggleChat", "Restore to reply", "RotateCcw", "border") : `<form data-form="chat"><textarea name="text" aria-label="Message" placeholder="Message Veritas…" rows="1" required>${esc(unsent.get(draftKey()) || "")}</textarea><div class="row">${chatProviders().length ? `<select aria-label="Agent" class="agent-choice"><option value="">Board tools</option>${chatProviders().map((n) => `<option value="${esc(n)}" ${engine === n ? "selected" : ""}>${esc(workspaceModelLabel(n) || n)}</option>`).join("")}</select><span class="grow"></span>` : "<small class='grow'>Veritas · Board tools</small>"}<button aria-label="Send" title="Send" class="primary icon">${I("ArrowUp")}</button></div></form>`}
 </section>`;
  const picker = dock.querySelector(".agent-choice");
  if (picker && piModel() && chatTask != null) {
    const option = [...picker.options].find(item => item.value === "Pi");
    if (option) { option.value = "Pi"; option.textContent = "Pi · " + piModel(); }
  }
  if (picker) {
    const skills = resourcesOf("Skill");
    if (skills.length) {
      const skill = document.createElement("select");
      skill.name = "skill";
      skill.dataset.draft = draftKey();
      skill.setAttribute("aria-label", "Agent skill");
      skill.add(new Option("No skill", ""));
      for (const item of skills) skill.add(new Option(item.name, item.id));
      if (previousSkill?.dataset.draft === draftKey()) skill.value = previousSkill.value;
      skill.disabled = !!c?.pending;
      skill.hidden = !engine;
      picker.form.prepend(skill);
    }
  }
  if (picker)
    picker.onchange = () => {
      engine = picker.value;
      const skill = picker.form.elements.skill;
      if (skill) skill.hidden = !engine;
      if (macAgent()) {
        if (engine !== "OpenAI") {
          cloudControl("endChat");
          picker.form.querySelector(".setup-cloud")?.remove();
        }
      } else if (engine)
        toast("Sending shares this thread and its context with " + (workspaceModelLabel(engine) || engine));
    };
  if (picker && !c?.pending) addProviderPreview(picker.form);
  const log = dock.querySelector(".chat-log");
  const input = dock.querySelector("textarea");
  if (input && c?.pending) {
    if (picker) {
      picker.value = c.pending.engine;
      picker.disabled = true;
    }
    input.disabled = true;
    input.placeholder = "Waiting for a reply…";
    input.form.querySelector("button").disabled = true;
  } else if (input) {
    input.oninput = () => {
      unsent.set(draftKey(), input.value);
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
    input.setSelectionRange(input.value.length, input.value.length);
  } else dock.querySelector("[data-a=toggleChat]")?.focus();
  const positionKey = draftKey();
  log.scrollTop = chatPositions.get(positionKey) ?? log.scrollHeight;
  log.onscroll = () => {
    if (log.scrollHeight - log.scrollTop - log.clientHeight > 36)
      chatPositions.set(positionKey, log.scrollTop);
    else chatPositions.delete(positionKey);
  };
}
async function sendChat(text) {
  if (engine === "OpenAI" && macAgent()) {
    const field = dock.querySelector("textarea");
    if (!await cloudControl("ready")) {
      if (!field?.isConnected || engine !== "OpenAI") return;
      const form = field.form;
      if (!form.querySelector(".setup-cloud")) {
        const setup = document.createElement("button");
        setup.type = "button";
        setup.className = "setup-cloud border";
        setup.textContent = "Set up OpenAI";
        setup.onclick = async () => {
          if (await manageCloud("configure")) setup.remove();
          field.focus();
        };
        form.append(setup);
      }
      toast("Add an API key to send this draft.");
      return;
    }
    if (!field?.isConnected || field.value.trim() !== text || engine !== "OpenAI") return;
  }
  const p = chatProject();
  if (
    selectedChat()?.pending ||
    archivedChats ||
    (p !== -1 && !activeProject(p))
  )
    return;
  const context = chatContext();
  if (engine && chatTask != null && checklistHold(chatTask))
    return toast("Open Run on this task to check the checklist worker.");
  if (engine && chatTask != null && !context.linkedTask)
    return toast("This task is no longer available.");
  const form = dock.querySelector('[data-form="chat"]');
  if (engine === "Pi" && (!piModel() || !context.linkedTask))
    return toast("Check Pi and open a task before sending.");
  const instructions = engine ? selectedSkill(form) : "";
  if ((workspaceModelLabel(engine) || ["Pi", "My OpenAI", "My Gemini", "My Gemini API"].includes(engine) || (!macAgent() && instructions)) &&
      !form?.querySelector(".cloud-preview[open]")) {
    const preview = form?.querySelector(".cloud-preview");
    if (preview) preview.open = true;
    return toast("Review the context and conversation before sending to " + engine + ".");
  }
  const reviewed = reviewedMessages.get(form);
  if (engine && form?.querySelector(".cloud-preview[open]")) {
    const messages = outgoingMessages(context, [...(selectedChat()?.messages || []), {role:"user", body:text}], macAgent() ? "" : instructions);
    if (!reviewed || reviewed.engine !== engine || JSON.stringify(reviewed.messages) !== JSON.stringify(messages) ||
        reviewed.skill !== instructions)
      return toast("Reopen the preview to review the current message.");
  }
  const originalKey = draftKey();
  let c = selectedChat();
  if (!c) {
    threadId = crypto.randomUUID();
    c = {
      id: threadId,
      project: p,
      ...(chatTask === null ? {} : { task: chatTask }),
      title: text
        .replace(
          /^(?:create|draft|write|make)\s+(?:an?\s+)?(?:(?:business|agentic)\s+)?sop\s+(?:for|to)\s+/i,
          "",
        )
        .slice(0, 65),
      messages: [],
    };
    db.chats.unshift(c);
  }
  c.messages.push({
    role: "user",
    author: db.people[me],
    body: text,
    time: now(),
  });
  delete c.notice;
  if (engine) {
    unsent.delete(originalKey);
    db.chats = [c, ...db.chats.filter((x) => x !== c)];
    c.pending = {
      requestId: crypto.randomUUID(),
      engine,
      mode: c.messages.length === 1 ? "start" : "follow-up",
    };
    pendingTurns.set(c.id, {
      status: "saving",
      requestId: c.pending.requestId,
    });
    save(false, undefined, () => watchTurn(c, context, instructions, reviewed));
    return drawChat();
  }
  const procedureName = text.match(/^start (?:the )?sop[ :]+([^\r\n]+)$/i)?.[1]?.trim();
  if (procedureName) {
    const matches = procedures().map((procedure, index) => ({ procedure, index }))
      .filter(({ procedure }) => !procedure.retired && procedure.name.toLowerCase() === procedureName.toLowerCase());
    const chosen = matches.length === 1 && !cannotEditBoard() ? matches[0] : null;
    const proposal = chosen && {
      index: chosen.index, name: chosen.procedure.name, edition: sopVersion(chosen.procedure),
    };
    c.messages.push({
      role: "assistant",
      author: "Veritas",
      body: proposal ? "Review " + proposal.name + " in a new task." :
        cannotEditBoard() ? "Your workspace role cannot start a procedure." : "Use the full name of one active SOP from Library.",
      time: now(),
      ...(proposal ? { proposedProcedure: proposal } : {}),
    });
    unsent.delete(originalKey);
    db.chats = [c, ...db.chats.filter((item) => item.id !== c.id)];
    save();
    return drawChat();
  }
  const newTitle = text.match(/^(?:rename (?:this|the) task to|change (?:this|the) task title to)[ :]+([^\r\n]+)$/i)?.[1]?.trim();
  if (newTitle) {
    const linked = context.linkedTask;
    const allowed = linked && !cannotEditBoard() && newTitle.length <= 120;
    c.messages.push({
      role: "assistant",
      author: "Veritas",
      body: allowed ? "Review the proposed title for VK-" + linked.id + "." :
        "Open a task you can edit and use a title of up to 120 characters.",
      time: now(),
      ...(allowed ? { proposedTitle: { task: linked.id, before: linked.title, after: newTitle } } : {}),
    });
    unsent.delete(originalKey);
    db.chats = [c, ...db.chats.filter((item) => item.id !== c.id)];
    save();
    return drawChat();
  }
  const proposedTask = text.match(/^(?:create|add|draft) (?:a )?task(?: for| to)?[ :]+([^\r\n]+)$/i)?.[1]?.trim();
  if (proposedTask) {
    const canDraft = !cannotEditBoard() && proposedTask.length <= 120;
    c.messages.push({
      role: "assistant",
      author: "Veritas",
      body: canDraft ? "Review the title and choose a project before you save."
        : cannotEditBoard() ? "Your workspace role cannot create tasks." : "Use a task title of up to 120 characters.",
      time: now(),
      ...(canDraft ? { proposedTask } : {}),
    });
    unsent.delete(originalKey);
    db.chats = [c, ...db.chats.filter((item) => item.id !== c.id)];
    save();
    return drawChat();
  }
  const intent = text.match(
    /(?:create|draft|write|make)\s+(?:an?\s+)?(?:(business|agentic)\s+)?sop\s+(?:for|to)\s+(.+)/i,
  );
  const previous = c.messages.findLast((m) => m.draft)?.draft;
  if (intent) {
    const agent = intent[1]?.toLowerCase() === "agentic";
    const draft = {
      agent,
      name: intent[2],
      purpose: intent[2],
      scope: context.name,
      inputs: context.goal,
      owner: -1,
      kind: db.tasks.find((t) => t.p === p && !t.bin)?.type ?? 0,
      steps: (p === -1 ? [] : context.tasks)
        .filter((t) => t.status !== "Done")
        .map((t) => t.title),
      tools: [],
    };
    c.messages.push({
      author: "Veritas",
      body:
        "I started a " +
        (agent ? "seven-section agentic" : "business") +
        " SOP for " +
        draft.name +
        ". " +
        (draft.steps.length
          ? "I used these open tasks as possible steps.\n" +
            draft.steps.map((x, i) => i + 1 + ". " + x).join("\n")
          : "What should the first step be?"),
      time: now(),
      draft,
      context,
    });
  } else {
    const request = boardRequest(text, context.name);
    const reply = { author: "Veritas", time: now(), role: "assistant" };
    // Work on an SOP continues here. Only a mention of tasks leaves it.
    const nextStep = previous && !/\btasks?\b/i.test(text) &&
      (/^add /i.test(text) || (!previous.steps.length && request !== "summary"));
    if (nextStep) {
      const step = text.replace(/^add (?:a step to )?/i, "");
      reply.draft = { ...previous, steps: [...previous.steps, step] };
      reply.body =
        "Added step " +
        reply.draft.steps.length +
        " to " +
        previous.name +
        ".\n" +
        step;
    } else if (request === "summary") {
      const open = context.tasks.filter((t) => t.status !== "Done");
      const blocked = /block|stuck/i.test(text);
      const rows = blocked ? open.filter((t) => t.blocked) : open;
      reply.body =
        context.name +
        " has " +
        rows.length +
        (blocked ? " blocked" : " open") +
        " task" +
        (rows.length === 1 ? "" : "s") +
        "." +
        rows
          .slice(0, 12)
          .map((t) => "\n• " + t.title + " (" + t.status + ")")
          .join("") +
        (rows.length > 12 ? "\nAnd " + (rows.length - 12) + " more." : "");
    } else if (request === "sop")
      reply.body =
        "Which process should I document? Try “Create an SOP for onboarding a new teammate.”";
    else
      reply.body = (request !== "change"
        ? "I can’t answer that from the board. I can summarize open work, find blockers, draft a task or start an SOP."
        : cannotEditBoard()
          ? "Nothing changed. Your workspace role can’t change tasks."
          : "Nothing changed. I can’t add or edit tasks this way, but I can draft one at a time. Try “Create a task to order flour.”") +
        " " + agentHint();
    c.messages.push(reply);
  }
  unsent.delete(originalKey);
  db.chats = [c, ...db.chats.filter((x) => x !== c)];
  save();
  drawChat();
}
function openChatConnection() {
  if (!session.personalChatConnection && !session.googleChatConnection && !session.geminiKeyConnection) return;
  const googleConnected = session.engines.includes("My Gemini");
  function keyForm(provider, label, agent, description) {
    const connected = session.engines.includes(agent);
    return `<form class="section stack" data-personal-provider="${provider}"><h2>${label}</h2>
      <p>${description}</p>
      <p class="muted">${UNCHECKED_CONNECTION}</p>
      <label class="field">${label} API key<input type="password" name="providerKey" autocomplete="off" required></label>
      <div class="wrap"><button class="primary">${connected ? "Replace key" : "Connect"}</button>
      ${connected ? '<button type="button" class="border" data-disconnect>Disconnect</button>' : ""}</div><p role="status"></p>
    </form>`;
  }
  const gemini = session.geminiKeyConnection;
  minimizeChat();
  show("My providers", `<div class="library-form">
    ${session.googleChatConnection ? `<section class="section stack">
      <h2>Google Gemini</h2>
      <p>Sign in to Google for this VERITAS session. Usage is charged to the configured Google Cloud quota project ${esc(session.googleChatProject)}.</p>
      <p class="muted">Google asks for Cloud Platform and Gemini permissions. VERITAS uses them to request model replies. ${UNCHECKED_CONNECTION}</p>
      <div class="wrap"><button type="button" class="border" data-google>${googleConnected ? "Disconnect Google" : "Connect Google"}</button></div>
      <p role="status" data-google-status></p>
    </section>` : ""}
    ${gemini ? keyForm("gemini", "Gemini", "My Gemini API",
      `Use ${esc(gemini.model)} through ${gemini.cloud ? "Google Cloud Agent Platform" : "the Gemini API"}. Your key stays on the server for this session. Provider charges may apply.`) : ""}
    ${session.personalChatConnection ? keyForm("openai", "OpenAI", "My OpenAI",
      "Use your OpenAI API account for this session. Requests selected as My OpenAI use your key and can incur charges.") : ""}
    <div>${btn("close", "Done", "", "border")}</div>
  </div>`);
  const root = screens.at(-1).content;
  const google = root.querySelector("[data-google]");
  if (google) google.onclick = async () => {
    google.disabled = true;
    try {
      const result = await api("chat/oauth", { action: googleConnected ? "disconnect" : "begin" });
      if (!root.isConnected) return;
      if (result.url) {
        const url = new URL(result.url);
        if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth") throw Error("Google sign-in address changed.");
        location.assign(url.href);
        return;
      }
      session.engines = session.engines.filter(name => name !== "My Gemini");
      action("close");
      drawChat();
      toast("Disconnected My Gemini.");
    } catch (error) {
      root.querySelector("[data-google-status]").textContent = error.message;
    } finally {
      google.disabled = false;
    }
  };
  for (const form of root.querySelectorAll("[data-personal-provider]")) {
    const isGemini = form.dataset.personalProvider === "gemini";
    const name = isGemini ? "My Gemini API" : "My OpenAI";
    const submit = async (operation) => {
      const field = form.elements.providerKey;
      const secret = operation === "connect" ? field.value.trim() : "";
      field.value = "";
      const controls = [...form.querySelectorAll("button")];
      controls.forEach(button => button.disabled = true);
      try {
        const result = await api("chat/connection", {
          action: operation, ...(isGemini ? { provider: "gemini" } : {}), ...(secret ? { secret } : {}),
        });
        if (!form.isConnected) return;
        session.engines = session.engines.filter(item => item !== name);
        if (result.connected) session.engines.push(name);
        action("close");
        if (result.connected) engine = name;
        else if (engine === name) engine = chatProviders()[0];
        drawChat();
        toast(result.connected ? "Key saved for this session." : "Disconnected " + name + ".");
      } catch (error) {
        form.querySelector("[role=status]").textContent = error.message;
      } finally {
        controls.forEach(button => button.disabled = false);
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      void submit("connect");
    };
    form.querySelector("[data-disconnect]")?.addEventListener("click", () => void submit("disconnect"));
  }
}
function chatAction(a, b) {
  const c = selectedChat();
  if (a === "cancelTurn") return cancelTurn(c);
  if (a === "checkTurn") return watchTurn(c);
  if (a === "detachTurn") {
    if (
      !c?.pending ||
      (sessionBusy({ id: c.task }) && !session.holders[c.task].mine)
    )
      return;
    delete c.pending;
    pendingTurns.delete(c.id);
    c.notice = "Stopped checking. The original request may still run.";
    save();
    return drawChat();
  }
  if (a === "chatClose") return closeChat();
  if (a === "chatMini") return minimizeChat();
  if (a === "chatResume") {
    chatTrigger = document.querySelector(".chat-launch");
    if (chatScope !== -1 && !activeProject(chatScope)) return openChat();
    if (page === "task" && chatTask != null && chatTask !== id)
      return openChat(roomOpen);
    return drawChat();
  }
  if (a === "chatPrompt") {
    const input = dock.querySelector("textarea");
    input.value = [
      "Summarize open work",
      "What's blocked?",
      "Create an SOP for ",
    ][+b];
    input.oninput();
    input.focus();
    if (b !== "2") input.form.requestSubmit();
    return;
  }
  if (a === "chatConnection") return openChatConnection();
  if (a === "chatProviderSetup") {
    minimizeChat();
    return visitSettings("agents");
  }
  if (a === "chatResult") {
    const linked = chatContext().linkedTask;
    const message = c?.messages[Number(b)];
    const row = linked && db.tasks.find(task => task.id === linked.id);
    if (!row || row.bin || row.s === 3 || row.s === 2 || cannotEditBoard() ||
        c?.archived || !message?.attemptId || !message.body?.trim() || gates.softwareEvidence(row)) return;
    minimizeChat();
    if (page !== "task" || task()?.id !== row.id) openTask(row.id);
    action("output");
    const editor = screens.at(-1)?.content.querySelector('form[data-form="output"] textarea');
    if (editor) {
      editor.value = message.body + "\n\nFrom " + message.author + " · Chat attempt " + message.attemptId;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return;
  }
  if (a === "chatCoding") {
    const linked = chatContext().linkedTask;
    if (!linked || cannotEditBoard() || !browserBoard || db.boardOnly || !window.webkit?.messageHandlers?.codingTask) return;
    minimizeChat();
    openTask(linked.id);
    return action("run");
  }
  if (a === "chatProcedure") {
    const proposed = c?.messages[Number(b)]?.proposedProcedure;
    if (cannotEditBoard() || c?.archived || !proposed) return;
    const procedure = procedures()[proposed.index];
    if (!procedure || procedure.retired || procedure.name !== proposed.name ||
        sopVersion(procedure) !== proposed.edition)
      return toast("The SOP changed. Ask again to use its current edition.");
    const problem = procedureProblem(procedure, toolsCatalog(), db.removedActions);
    if (problem) return toast(problem);
    if (!db.projects.some((_, index) => activeProject(index)))
      return toast("Create or restore a project before starting this SOP.");
    minimizeChat();
    show("New task", "", "create:0");
    const form = screens.at(-1).content.querySelector("form");
    chooseChecklist(form, "sop:" + proposed.index);
    if (activeProject(c.project)) form.elements.projectId.value = c.project;
    return;
  }
  if (a === "chatRename") {
    const change = c?.messages[Number(b)]?.proposedTitle;
    const linked = chatContext().linkedTask;
    if (cannotEditBoard() || c?.archived || !change || !linked ||
        linked.id !== change.task || c.task !== change.task || !change.after?.trim() ||
        change.after.length > 120) return;
    if (linked.title !== change.before) return toast("The task title changed. Ask again to review the latest title.");
    const workspace = session.workspace;
    const mutation = crypto.randomUUID();
    minimizeChat();
    show("Review title change", `<form class="library-form" data-chat-rename>
      <p>VK-${change.task} · ${esc(change.before)}</p>
      <label class="field">New title<input value="${esc(change.after)}" readonly></label>
      <div class="wrap"><button class="primary">Apply title change</button>${btn("close", "Cancel")}</div>
      <p role="status"></p></form>`);
    const form = screens.at(-1).content.querySelector("[data-chat-rename]");
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector(".primary");
      if (button.disabled || session.workspace !== workspace || cannotEditBoard()) return;
      button.disabled = true;
      try {
        if (browserBoard) {
          const row = db.tasks.find(task => task.id === change.task && !task.bin && taskLinks.visibleTask(db, task));
          if (!row || row.title !== change.before) throw Error("The task title changed. Ask again.");
          row.title = change.after;
          save(false, undefined, () => {
            if (form.isConnected) action("close");
            toast("Updated VK-" + change.task + ".");
          });
          return;
        }
        const current = await api("tasks", { workspace, task: change.task, action: "list" });
        if (!form.isConnected || session.workspace !== workspace) return;
        if (current.title !== change.before) throw Error("The task title changed. Ask again.");
        await api("tasks", { workspace, task: change.task, action: "edit", mutation,
          revision: current.revision, version: current.version, patch: { title: change.after } });
        await syncWorkspace();
        if (form.isConnected) action("close");
        toast("Updated VK-" + change.task + ".");
      } catch (error) {
        if (!form.isConnected) return;
        form.querySelector("[role=status]").textContent = error.message;
        button.disabled = false;
      }
    };
    return;
  }
  if (a === "chatTaskDraft") {
    const title = c?.messages[Number(b)]?.proposedTask;
    if (cannotEditBoard() || c?.archived || typeof title !== "string" || !title.trim() ||
        title.length > 120 || !db.projects.some((_, index) => activeProject(index))) return;
    const projectId = activeProject(c.project) ? c.project : db.projects.findIndex((_, index) => activeProject(index));
    minimizeChat();
    show("New task", taskFields([title, "", { projectId }]), "create:0");
    bindChecklist(screens.at(-1).content.querySelector("form"));
    return;
  }
  if (a === "chatSop") {
    const draft = c?.messages[+b]?.draft;
    if (draft) {
      minimizeChat();
      show("Review SOP draft", sopForm(draft, true), "sop", "Save to Library");
    }
    return;
  }
  if (a === "chatArchive") {
    const pop = $("#history");
    pop.innerHTML = historyMarkup(pop.dataset.archive !== "yes");
    pop.dataset.archive = pop.dataset.archive === "yes" ? "no" : "yes";
    pop.querySelector("button").focus();
    return;
  }
  if (["newChat", "thread", "toggleChat"].includes(a)) {
    if (macAgent()) cloudControl("endChat");
    engine = "";
  }
  if (a === "newChat") {
    engine = preferredAgent();
    threadId = null;
    archivedChats = false;
  }
  if (a === "thread") {
    archivedChats = !!db.chats.find((x) => x.id === b).archived;
    threadId = b;
    const chosen = db.chats.find((x) => x.id === b);
    chatScope = chosen.project;
    chatTask = chosen.task ?? null;
  }
  if (a === "toggleChat" && c) {
    c.archived = !c.archived;
    archivedChats = false;
    threadId = c.archived ? null : c.id;
    save();
  }
  drawChat();
}

let engine = "";
const pendingTurns = new Map();
function turnStatus(c) {
  if (!c) return "";
  if (!c.pending)
    return c.notice
      ? '<small class="turn-status" role="status">' + esc(c.notice) + "</small>"
      : "";
  const state = pendingTurns.get(c.id);
  if (!state) return "";
  if (
    state.status === "unavailable" &&
    sessionBusy({ id: c.task }) &&
    !session.holders[c.task].mine
  )
    return '<small class="turn-status" role="status">Another browser holds this task. Request control in More → Run.</small>';
  const waiting = state.status === "queued";
  const ticket = waiting ? state.queueId : state.attemptId;
  const detail = {
    saving: "Saving message…",
    sending: "Submitting request…",
    checking: "Checking request…",
    queued: "Queued · See Settings → Automation for approvals",
    running: state.progress?.phase === "streaming" ? "Pi is writing a reply…" : "Working",
    unavailable: state.issue || "Cannot verify this request. Check again before resending.",
  }[state.status];
  const controls =
    state.status === "unavailable"
      ? btn("checkTurn", "Check again", "", "border") +
        btn("detachTurn", "Stop checking")
      : !state.offline && ["queued", "running"].includes(state.status)
        ? btn("cancelTurn", "Cancel", "", "border")
        : "";
  return (
    '<div class="turn-status wrap" role="status"><div class="grow"><b>' +
    esc(state.offline ? "Reconnecting…" : detail) +
    "</b>" +
    (ticket
      ? "<small>" +
        (waiting ? "Queue" : "Attempt") +
        " · " +
        esc(ticket) +
        "</small>"
      : "") +
    "</div>" +
    controls +
    "</div>"
  );
}
function turnRef(c, state) {
  return {
    threadId: c.id,
    requestId: c.pending.requestId,
    queueId: state.queueId,
    attemptId: state.attemptId,
  };
}
function showTurn(id) {
  if (chatOpen && !roomOpen && !squadOpen && threadId === id) drawChat();
}
function acceptTurn(id, requestId, result) {
  const c = db.chats?.find((x) => x.id === id);
  const previous = pendingTurns.get(id);
  if (c?.pending?.requestId !== requestId || previous?.requestId !== requestId)
    return;
  if (
    result.threadId !== id ||
    (previous.queueId && previous.queueId !== result.queueId) ||
    (previous.attemptId && previous.attemptId !== result.attemptId) ||
    previous.revision > result.revision
  )
    return;
  if (result.status === "running" || result.status === "queued") {
    pendingTurns.set(id, { requestId, ...result });
    if (previous.offline || previous.status !== result.status || previous.progress?.phase !== result.progress?.phase) showTurn(id);
    return;
  }
  if (result.status === "completed") {
    c.messages.push({
      role: "assistant",
      author: workspaceModelLabel(result.agent) || result.agent,
      time: now(),
      body: result.reply,
      attemptId: result.attemptId,
    });
  } else {
    c.notice = result.notice || {
      cancelled: "Request cancelled.",
      interrupted:
        "Request interrupted. Check the local agent before resending.",
      expired: "Agent session expired. Check progress before retrying.",
      failed: "Agent unavailable. Check the connection and try again.",
    }[result.status];
  }
  delete c.pending;
  pendingTurns.delete(id);
  save();
  showTurn(id);
}
async function cancelTurn(c) {
  const state = pendingTurns.get(c?.id);
  if (!state?.attemptId || !c?.pending) return;
  try {
    if (macAgent()) {
      await macAgent().postMessage({action:"cancel", id:state.requestId});
      return;
    }
    const result = await api("agent/cancel", turnRef(c, state));
    acceptTurn(c.id, state.requestId, result);
  } catch (e) {
    toast(e.message);
  }
}
async function watchTurn(c, context, skill, reviewed) {
  if (!c?.pending) return;
  const { requestId, engine: choice, mode } = c.pending;
  const id = c.id;
  const initial = { requestId, status: context ? "sending" : "checking" };
  pendingTurns.set(id, initial);
  if (context) showTurn(id);
  let launch = context
    ? {
        ...turnRef(c, initial),
        task: c.task,
        engine: choice,
        mode,
        previewRevision: reviewed?.revision,
        providerRevision: reviewed?.providerRevision,
        messages: outgoingMessages(context, c.messages, macAgent() ? "" : skill),
      }
    : null;
  if (macAgent()) {
    const base = {threadId:id, attemptId:requestId, agent:choice, revision:1};
    // Restoring a saved conversation must never repeat a paid request.
    if (!launch) return acceptTurn(id, requestId, {...base, status:"interrupted"});
    acceptTurn(id, requestId, {...base, status:"running"});
    try {
      const result = await macAgent().postMessage({
        action: "send", id: requestId, thread: String(id), provider: choice,
        ...(choice === "Pi" ? { task: String(c.task) } : {}),
        ...nativeRequest(launch.messages, skill),
      });
      acceptTurn(id, requestId, {...base,...result});
    } catch (e) {
      acceptTurn(id, requestId, {...base, status:"failed", notice:e.message});
    }
    return;
  }
  let delay = 200;
  while (!ending && pendingTurns.get(id)?.requestId === requestId) {
    const current = db.chats?.find((x) => x.id === id);
    if (current?.pending?.requestId !== requestId) {
      pendingTurns.delete(id);
      return;
    }
    const prior = pendingTurns.get(id);
    try {
      const result = await api(
        launch ? "agent/launch" : "agent/status",
        launch || turnRef(current, prior),
      );
      launch = null;
      acceptTurn(id, requestId, result);
      delay = result.retryAfterMs || 400;
    } catch (e) {
      // A failed response may have come after admission. Only inspect the original request.
      launch = null;
      if (pendingTurns.get(id) !== prior) return;
      if (e.status && (e.status < 500 || e.status === 503)) {
        pendingTurns.set(id, { requestId, status: "unavailable", issue:[429,409].includes(e.status)?e.message:"" });
        showTurn(id);
        return;
      }
      // Connectivity is separate from the last confirmed queue or attempt.
      pendingTurns.set(id, { ...prior, offline: true });
      if (!prior.offline) showTurn(id);
      delay = Math.min(10000, delay * 2);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
