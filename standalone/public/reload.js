// Consume once at startup, even when boot will show a sign-in screen.
const reloadDraftKey = "vk.reload.drafts";
let reloadDraft;
try {
  const stored = sessionStorage.getItem(reloadDraftKey);
  sessionStorage.removeItem(reloadDraftKey);
  if (
    stored &&
    performance.getEntriesByType("navigation")[0]?.type === "reload"
  )
    reloadDraft = JSON.parse(stored);
} catch {
  // Session storage is optional.
}

// Only reopen editors. Never dispatch arbitrary actions or restore hidden
// authority, credentials, file inputs, confirmation dialogs or submitters.
const draftEditors =
  /^(?:briefDraft|create:\d+|bulkEdit|project|rename|saveview|type:\d+|(?:template|sop|addAction)(?::\d+)?|edit(?:Skill|Reference)(?::[\w-]+)?)$/;
const taskEditors =
  /^(?:edit(?::title|:description)?|workflow:(?:step-failed|work-cancelled)|subtask|output|step|block|handoff|requirement|editCheck:\d+|revise|approve|goal|rules|linkTask|helperProfile)$/;
const inlineDrafts =
  /^(?:name|boardDefaults|recurring|defaultAgent|linkCommit)$/;
const touchedForms = new WeakSet();
document.addEventListener("input", ({ target }) => {
  if (target.form) touchedForms.add(target.form);
});

function draftControls(form) {
  return [
    ...form.querySelectorAll("input[name],select[name],textarea[name]"),
  ].filter(
    (el) =>
      !el.readOnly &&
      !["file", "password", "hidden"].includes(el.type) &&
      el.autocomplete !== "off" &&
      !el.closest("fieldset[disabled]"),
  );
}
function draftValues(form) {
  return draftControls(form).map((el) => {
    const check = ["checkbox", "radio"].includes(el.type);
    const initial = check
      ? el.defaultChecked
      : el.options
        ? ([...el.options].find((o) => o.defaultSelected) || el.options[0])
            ?.value
        : el.defaultValue;
    return {
      name: el.name,
      initial,
      value: check ? el.checked : el.value,
      choice: check ? el.value : el.selectedOptions?.[0]?.textContent,
    };
  });
}
function captureEditor(form) {
  const helper = form.closest("vk-helpers")?.picker?.value;
  const route = helper ? "helperProfile" : form.dataset.form;
  if (
    !draftEditors.test(route) &&
    !inlineDrafts.test(route) &&
    !taskEditors.test(route)
  )
    return;
  const { template, draft, starter } = form.dataset;
  const fields = draftValues(form);
  if (!touchedForms.has(form) && !fields.some((f) => f.value !== f.initial))
    return;
  return {
    route,
    key: draftShelf.keyFor(form),
    ...(route==="briefDraft" ? {brief:form.briefSnapshot()} : {}),
    fields,
    template,
    draft,
    starter,
    example: form.dataset.example,
    ...(route==="bulkEdit"?{selection:[...selected],revision:session.revision}:{}),
    helper,
    goal: form.goalRoute,
    review: !!form.querySelector(".sop-save[open]"),
    expanded: !!form.querySelector('.review-fields[aria-expanded="true"]'),
  };
}

window.addEventListener("pagehide", () => {
  try {
    sessionStorage.removeItem(reloadDraftKey);
    if (ending || !session || session.login) return;
    const forms =
      document.querySelector("dialog[data-recovery]")?.drafts ??
      [...app.querySelectorAll("main form[data-form],main vk-helpers form")]
        .map(captureEditor)
        .filter(Boolean);
    const messages = [...unsent].filter(
      ([key, text]) => text && !outgoing.has(key),
    );
    const comments = [...commentDrafts].filter(([, text]) => text);
    const rename = app.querySelector(".rename-task input");
    const title = rename && {
      key:draftShelf.keyFor(rename.form),
      task: Number(rename.form.dataset.task),
      value: rename.value,
      initial: rename.defaultValue,
      selectionStart: rename.selectionStart,
      selectionEnd: rename.selectionEnd,
    };
    if (!forms.length && !messages.length && !comments.length && !title) return;
    sessionStorage.setItem(
      reloadDraftKey,
      JSON.stringify({
        scope: homeKey("drafts"),
        role: db.accounts[me].role,
        page,
        view,
        p,
        task: page === "task" ? id : null,
        forms,
        keys:[...draftShelf.conversations],
        position:draftShelf.position(chatOpen ? dock : app.querySelector("main")),
        comments,
        messages,
        title,
        chat:
          chatOpen && !squadOpen && messages.length
            ? { roomOpen, chatScope, chatTask, threadId }
            : null,
      }),
    );
  } catch {
    // A full or disabled store must not interrupt navigation.
  }
});

function reopenEditor(saved) {
  const { route, template, draft, starter, goal } = saved;
  if (route==="briefDraft") {
    if (cannotEditBoard() || !saved.brief || !["library","task"].includes(page) ||
        (page==="task" && task()?.id!==saved.brief.task)) return;
    return briefEditor.openBrief("brief",saved.brief.task,saved.brief);
  }
  if (inlineDrafts.test(route))
    return [...app.querySelectorAll("main form")].find(
      (f) => f.dataset.form === route,
    );
  if (
    !draftEditors.test(route) &&
    !(page === "task" && taskEditors.test(route))
  )
    return;
  if (
    restrictedAction(route.split(":")[0]) ||
    (route.startsWith("create:") && cannotEditBoard())
  )
    return;
  if (
    route.startsWith("addAction:") &&
    db.removedActions?.includes(Number(route.split(":")[1]))
  )
    return;
  if(route==="bulkEdit"){
    if(page!=="project"||cannotEditBoard()||session.revision!==saved.revision||
       !Array.isArray(saved.selection)||!saved.selection.length||
       !saved.selection.every(key=>db.tasks.some(t=>t.id===key&&t.p===p&&!t.bin)))return;
    bulk=true;
    selected=[...saved.selection];
  }
  if (route === "helperProfile") {
    const helpers = app.querySelector("vk-helpers");
    if (!helpers || !helpers.candidates.some((c) => c.key === saved.helper))
      return;
    helpers.picker.value = saved.helper;
    helpers.describe();
    const details = helpers.querySelector("details.project-guide");
    if (details) details.open = true;
    return details?.querySelector("form");
  }
  if (route.startsWith("create:")) {
    if (p < 0) return;
    action("new:" + route.split(":")[1]);
    const form = app.querySelector(".screen form");
    if (form && template !== undefined) {
      const picker = form.querySelector("[data-templates]");
      if (![...picker.options].some((o) => o.value === template)) return;
      chooseChecklist(
        form,
        template.includes(":") ? template : Number(template),
      );
    }
  } else if (route === "sop" && draft !== undefined && /^\d+$/.test(draft))
    action("resumeSop:" + draft);
  else if (route === "sop" && starter !== undefined && /^\d+$/.test(starter))
    useStarter(Number(starter));
  else if (route === "goal" && Array.isArray(goal)) goalEditor(task(), ...goal);
  else if (route === "editSkill" && saved.example)
    openResource(route, saved.example === "true" ? "example" : saved.example);
  else if (route === "rules") editRules(task());
  else if (route === "linkTask") {
    action("more");
    if (app.querySelector('[data-a="linkTask"]')) editLink(task());
  } else if (route === "edit") action("edit:both");
  else action(route);
  const form = [...app.querySelectorAll("main form")].find(
    (f) => f.dataset.form === route,
  );
  if (!form) return;
  if (route.startsWith("sop")) {
    const format = form.querySelector("select[name=format]");
    const agent = saved.fields.some(
      (f) => f.name === "format" && f.value === "agent",
    );
    if (format && agent) {
      format.value = "agent";
      switchFormat(form, format.value);
    }
    if (saved.review && form.querySelector(".sop-save"))
      reviewSop(form, form.querySelector(".sop-save"));
    const toggle = form.querySelector(".review-fields");
    if (
      toggle &&
      saved.expanded !== (toggle.getAttribute("aria-expanded") === "true")
    )
      toggle.click();
  }
  return form;
}

function fillDraft(form, saved) {
  const controls = draftControls(form);
  const current = draftValues(form);
  const { fields, route } = saved;
  // The task composer may have independently saved the same private draft.
  const composer = route.startsWith("create:");
  if (
    fields.length !== current.length ||
    fields.some((f, i) => {
      const el = controls[i];
      return (
        f.name !== current[i].name ||
        ((!composer || saved.template !== undefined) &&
          f.initial !== current[i].initial &&
          f.value !== current[i].value) ||
        (el.options
          ? ![...el.options].some(
              (o) => o.value === f.value && o.textContent === f.choice,
            )
          : f.choice !== current[i].choice)
      );
    })
  )
    return false;
  fields.forEach(({ value }, i) => {
    const el = controls[i];
    if (typeof value === "boolean") el.checked = value;
    else el.value = value;
  });
  touchedForms.add(form);
  if (composer) {
    bindSteps(form);
    form.oninput?.();
  }
  if (route.startsWith("addAction")) form.elements.effect.onchange();
  if (route === "recurring")
    form.elements.kind.dispatchEvent(new Event("change", { bubbles: true }));
  if (route === "revise")
    form.elements.text.dispatchEvent(new Event("input", { bubbles: true }));
  if (form.elements.projectTone) {
    form.elements.projectTone.oninput();
    form.elements.start.oninput();
  }
  if (form.querySelector(".color-fields")) {
    form.elements.title.oninput();
    form.elements.hex.oninput();
    form.elements.start?.oninput?.();
  }
  return true;
}
function recoverText(drafts) {
  const panel = document.createElement("dialog");
  panel.className = "alert-panel";
  panel.dataset.recovery = "";
  panel.drafts = drafts;
  const info = document.createElement("p");
  info.textContent =
    "The editor changed. Copy your draft before returning to your work.";
  const text = document.createElement("textarea");
  text.readOnly = true;
  text.rows = 10;
  text.setAttribute("aria-label", "Recovered draft");
  text.value = drafts
    .flatMap((saved) => saved.fields)
    .map((f) => f.name + ": " + f.value)
    .join("\n");
  const close = document.createElement("button");
  close.textContent = "Close";
  close.onclick = () => panel.close();
  panel.onclose = () => panel.remove();
  panel.setAttribute("aria-label", "Recover your work");
  panel.append(info, text, close);
  document.body.append(panel);
  openReview(panel);
  text.select();
}
function restoreDrafts() {
  const data = reloadDraft;
  reloadDraft = null;
  if (
    !data ||
    data.scope !== homeKey("drafts") ||
    data.role !== db.accounts[me].role
  )
    return;
  try {
    for (const [name,key] of data.keys||[]) draftShelf.conversations.set(name,key);
    for (const [key, text] of data.messages) unsent.set(key, text);
    for (const [key, text] of data.comments) {
      if (
        !viewer() &&
        db.tasks.some((t) => t.id === key && taskLinks.visibleTask(db, t))
      )
        commentDrafts.set(key, text);
    }
    const comment = app.querySelector(
      '[data-form="comment"] input[name=title]',
    );
    if (comment && commentDrafts.has(id)) comment.value = commentDrafts.get(id);
    if (
      data.page !== page ||
      (page === "task" ? data.task !== id : data.view !== view || data.p !== p)
    )
      return;
    let restored = false;
    if (data.forms.some((f) => !f.route)) return recoverText(data.forms);
    if (data.title && !cannotEditBoard()) {
      const item = db.tasks.find((t) => t.id === data.title.task);
      const trigger = boardItemButton(data.title.task);
      if (item && trigger && (page !== "task" || item.id === id)) {
        if (item.title !== data.title.initial)
          return recoverText([
            { fields: [{ name: "Title", value: data.title.value }] },
          ]);
        renameInline(trigger, item, data.title);
        draftShelf.attach(app.querySelector(".rename-task"),data.title.key);
        restored = true;
      }
    }
    for (const saved of data.forms) {
      try {
        const form = reopenEditor(saved);
        if (!form || !fillDraft(form, saved)) return recoverText(data.forms);
        draftShelf.attach(form,saved.key);
      } catch {
        return recoverText(data.forms);
      }
      restored = true;
    }
    const chat = data.chat;
    if (
      chat &&
      chat.chatScope === scopeOfPage() &&
      chat.chatTask === (page === "task" ? id : null)
    ) {
      chatScope = chat.chatScope;
      chatTask = chat.chatTask;
      threadId = chat.threadId;
      if (
        unsent.has(chat.roomOpen ? roomKey() : draftKey()) &&
        (!threadId || selectedChat())
      )
        openChat(chat.roomOpen);
    }
    if (restored) draftShelf.notice("Draft restored");
    draftShelf.place(chatOpen ? dock : app.querySelector("main"),data.position);
  } catch {
    // Stale data must never prevent startup.
    toast("Could not reopen this draft.");
  }
}
