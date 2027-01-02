const roles = ["member", "viewer", "admin", "reviewer"];
const roleLabels = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  reviewer: "Reviewer",
  viewer: "Read-only",
  removed: "Removed",
};
const responsibilities = {
  owner:
    "Manage access, member recovery and invitations, and edit all projects.",
  admin: "Manage invitations and edit all projects.",
  member: "Edit shared work, discuss tasks and review work.",
  reviewer: "Comment, use team chat and decide reviews assigned to you.",
  viewer: "Read shared work and manage your own preferences.",
};
function confirmAccess(i, next) {
  const account = db.accounts[i];
  const remove = next === "removed";
  const panel = document.createElement("dialog");
  panel.className = "sync-warning stack compare";
  panel.setAttribute("aria-labelledby", "access-title");
  panel.innerHTML = `<h2 id="access-title">${remove ? "Remove access?" : "Change role?"}</h2>
  <div class="row"><span class="avatar">${esc(account.name.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join("").toUpperCase())}</span><div class="profile"><b>${esc(account.name)}</b><small>@${esc(account.username)}</small></div></div>
  <dl class="setting-changes"><div><dt>Current role</dt><dd>${roleLabels[account.role]}</dd></div><div><dt>New access</dt><dd><strong>${roleLabels[next]}</strong></dd></div></dl>
  <p>${remove ? "This signs them out and disables their password and recovery key. Their work stays in the workspace." : responsibilities[next]}</p>
  <div class="wrap"><button class="${remove ? "danger border" : "primary"}">${remove ? "Remove access" : "Change role"}</button><button autofocus>Cancel</button></div>`;
  document.body.append(panel);
  panel.onclose = () => {
    panel.remove();
    if (document.activeElement === document.body)
      inboxTrigger()?.focus({ preventScroll: true });
  };
  const [confirm, cancel] = panel.querySelectorAll("button");
  cancel.onclick = () => panel.close();
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    confirm.disabled = cancel.disabled = true;
    panel.oncancel = (e) => e.preventDefault();
    await teamAction(remove ? "remove" : "role", {
      id: account.id,
      previous: account.role,
      ...(remove ? {} : { role: next }),
    });
    panel.close();
    app.querySelector('[data-change="role:' + i + '"]')?.focus();
  };
  openReview(panel);
}
function roleGuide() {
  return `<details class="role-guide"><summary>Role responsibilities</summary>${Object.entries(
    responsibilities,
  )
    .map(([role, text]) => `<p><b>${roleLabels[role]}</b> · ${text}</p>`)
    .join("")}</details>`;
}
function peoplePage() {
  const owner = me === 0,
    manage = owner || db.accounts[me].role === "admin";
  return `<div class="stack"><div class="bar"><h2>Local members</h2>${manage ? btn("invite", "Add member", "UserPlus", "border") : ""}</div>
 ${db.accounts
   .map(
     (account, i) =>
       `<div class="row ${i ? "team-person" : ""}">${av(i)}<span class="grow">${esc(db.people[i])} <small>@${esc(account.username)}</small>${db.accounts.length > 1 && account.role !== "removed" ? ` <small data-presence="${i}"></small>` : ""}</span>${
         i && owner && account.role !== "removed"
           ? select(
               "role:" + i,
               roles.map((role) => roleLabels[role]),
               roles.indexOf(account.role),
               "Role for " + esc(db.people[i]),
             )
           : "<small>" + roleLabels[account.role] + "</small>"
       }${owner && i && account.role !== "removed" ? ib("resetMember:" + i, "Reset access for " + esc(db.people[i]), "LockKeyhole") + ib("removeMember:" + i, "Remove access for " + esc(db.people[i]), "X") : ""}</div>`,
   )
   .join("")}
 ${db.accounts.length > 1 ? roleGuide() : ""}
 <vk-policy></vk-policy>
 ${
   manage
     ? `<div class="bar sectionhead"><h2>Invitations</h2>${btn("invite", "New invitation", "UserPlus", "border")}</div>${
         db.invites
           .map((x, i) => {
             const recipient = x.username
               ? " · @" + esc(x.username) + " · " + roleLabels[x.role]
               : "";
             const state = x.accepted
               ? "Accepted · " + esc(new Date(x.accepted).toLocaleString())
               : session.team && !x.username
                 ? "Revoke and issue a verified invitation"
                 : "Pending · expires " +
                   esc(new Date(x.expires).toLocaleString());
             return `<div class="wrap"><span class="grow">${esc(x.label)}${recipient}<br><small>${state}</small></span>${x.accepted ? "" : (x.username ? btn("resendInvite:" + x.id, "Replace link", "", "border") : "") + btn("revoke:" + x.id, "Revoke", "", "danger")}</div>`;
           })
           .join("") || '<p class="muted">No pending invitations.</p>'
       }`
     : ""
 }</div>`;
}
class WorkspaceChatModels extends HTMLElement {
  connectedCallback() {
    let settings = session.workspaceChatSettings;
    if (!settings) return;
    this.innerHTML = `<form class="section stack" aria-label="Workspace models">
      <h2>Workspace models</h2>
      <p>Choose which models members can use in Ask AI. Approved models share a limit of ${settings.monthlyLimit} requests per month.</p>
      <div class="stack" role="group" aria-label="Approved models">${settings.models.map(({ model, approved }) =>
        `<label class="check"><input type="checkbox" name="model" value="${esc(model)}" ${approved ? "checked" : ""}>${esc(model)}</label>`).join("")}</div>
      <div class="wrap"><button type="submit" class="border">Save model access</button><span role="status"></span></div>
    </form>`;
    const form = this.firstElementChild;
    form.onsubmit = async (event) => {
      event.preventDefault();
      const button = form.querySelector("button");
      const status = form.querySelector('[role="status"]');
      if (button.disabled) return;
      button.disabled = true;
      try {
        const models = new FormData(form).getAll("model");
        const updated = await api("chat/workspace-models", { models, revision: settings.revision });
        settings = updated;
        session.workspaceChatSettings = updated;
        status.textContent = "Model access saved.";
      } catch (error) {
        if (error.status === 409) {
          status.textContent = "Model access changed. Reload Settings to review the current choices.";
          return;
        }
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
  }
}
customElements.define("vk-workspace-chat-models", WorkspaceChatModels);

function accessSettings() {
  if (session.personal)
    return (
      '<div class="stack"><h2>Personal board</h2><p>' +
      boardSafety.place() +
      ' It has no password. Switching workspaces keeps it here.</p><p role="status" id="offline-status">' +
      offlineStatus +
      '</p><div class="wrap">' +
      btn("workspaces", "Switch workspace", "", "border") +
      "</div></div>"
    );
  const user = db.accounts[me];
  return `<div class="stack access"><div class="bar"><h2>${session.team ? "Team account" : "Local account"}</h2><div class="wrap">${btn("workspaces", "Switch workspace", "", "border")}${btn("logout", "Sign out", "", "border")}</div></div><p>${esc(db.people[me])} · @${esc(user.username)}</p><small>Member ID · ${esc(user.id)}</small><p>Changing your display name keeps your username and member ID.</p>
 ${tokenManager() ? "<vk-audit-log></vk-audit-log>" : ""}
 <vk-browsers></vk-browsers>
 ${session.workspaceChatSettings ? "<vk-workspace-chat-models></vk-workspace-chat-models>" : ""}
 ${localProviderOwner() ? "<vk-local-readers></vk-local-readers><vk-callers></vk-callers>" : ""}
 <h2 class="sectionhead">Sign-in and recovery</h2><p>Each team member signs in with a username and password.</p>
 ${btn("password", "Change password", "", "border")}<details><summary>Forgot your password?</summary><p>Sign out, select Forgot password and use your single-use recovery key. Resetting signs you out on every device and replaces your old key. Save the new key offline.</p><p>Lost your key? Ask the owner for a reset. The server operator can reset the owner’s access locally. Recovery does not use email.</p></details>
 <h2 class="sectionhead">Tailscale</h2>${session.local && me === 0 ? `<div class="row">${btn("network", "Check Tailscale", "Laptop", "border")}</div><p role="status" id="network-status">Check the host and its private Serve route.</p>` : "<p>Connect to your team's tailnet and open the HTTPS address supplied by the owner.</p>"}</div>`;
}
function showInvitation(code, username) {
  const address = location.origin;
  const link = address + "/#" + new URLSearchParams({ join: code, ...(username ? { user: username } : {}) });
  const here = /^(localhost|127(\.\d+){3}|\[::1\]|.*\.localhost)$/.test(location.hostname);
  show(
    "Invitation link",
    `<p>Send this link privately to one person. It opens the join page with the code filled in. It works once and expires in 24 hours. A replacement stops earlier links.</p>
    <p>${username ? `For @${esc(username)} · ` : ""}Opens ${esc(address)}</p>
    ${here ? '<p role="note" class="invite-warning">This address only works on this computer. To invite someone on another device, open VERITAS at your team’s private address and create the invitation there.</p>' : "<p>They must be on your team’s private network first.</p>"}
    <label class="field">Invitation link<input name="link" readonly></label>
    <p>Joining in the Mac app? Connect to the team, choose <b>Join workspace</b> and enter this code.</p><code class="note" style="user-select:all;overflow-wrap:anywhere">${esc(code)}</code>
    <div class="wrap"><button type="button" class="primary" data-copy="link">Copy link</button><button type="button" class="border" data-copy="code">Copy code</button>${btn("close", "Done")}</div><p role="status" data-copied></p>`,
  );
  const root = app.querySelector(".screen");
  const field = root.querySelector("[name=link]");
  field.value = link;
  field.onfocus = () => field.select();
  const status = root.querySelector("[data-copied]");
  root.querySelector("[data-copy=link]").onclick = () => copyField(field, status, "Link");
  root.querySelector("[data-copy=code]").onclick = () => {
    const shown = root.querySelector("code");
    return copyField({
      value: code,
      focus() {},
      select: () => getSelection().selectAllChildren(shown),
    }, status, "Code");
  };
}
async function teamAction(action, data) {
  try {
    if (action === "network") {
      const el = $("#network-status");
      const button = $("[data-a=network]");
      if (!el || !button || button.disabled) return;
      button.disabled = true;
      el.textContent = "Checking…";
      try {
        el.textContent = (await api("tailscale", {})).message;
      } catch (error) {
        el.textContent = error.message || "Could not check Tailscale. Try again.";
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === "export") return exportCopy(db);
    if (action === "logout") {
      if (saving || queued) return toast("Wait for changes to save.");
      await api("logout", {});
      return leaveSession();
    }
    if (action === "password") {
      if (saving || queued) return toast("Wait for changes to save.");
      await api(action, data);
      return leaveSession();
    }
    const result = await api(action, data);
    // A one-time code belongs to the completed change. A failed list refresh
    // must never hide it or prompt a second invitation or password reset.
    if (result.code) {
      screens.length = 0;
      if (action === "invite") {
        gettingStarted.finished("invite");
        showInvitation(result.code, data.username ?? db.invites.find((x) => x.id === data.resend)?.username);
        screens.at(-1).refreshMembers = true;
        return;
      }
      const account = db.accounts.find((x) => x.id === data.id);
      show("Recovery key", '<div class="stack" data-save-key></div>');
      const root = app.querySelector("[data-save-key]");
      let removed;
      const forget = saveKeyPage(root, {
        key: result.code,
        username: account.username,
        intro: `<p>Give this key privately to @${esc(account.username)}. They choose Forgot password at sign-in and enter it. Their earlier key no longer works, and they were signed out. It is shown once.</p>`,
        finish: "Done",
        done: returnFromScreen,
      });
      // Leaving this page any other way ends it too.
      removed = new MutationObserver(() => {
        if (root.isConnected) return;
        removed.disconnect();
        forget();
      });
      removed.observe(app, { childList: true, subtree: true });
      screens.at(-1).refreshMembers = true;
      return;
    }
    // The write succeeded. Retry only the read if the connection drops.
    await syncWorkspace();
  } catch (err) {
    if (action === "role") render();
    toast(err.message);
  }
}

function switchWorkspace() {
  if (saving || queued || failed)
    return toast("Finish saving before switching workspaces.");
  if (
    screens.length ||
    [...unsent.values()].some((s) => s.trim()) ||
    document.querySelector("#edit-type,.inline-editor,.type-editor")
  )
    return toast(
      "Finish or close the editor and clear any chat draft before switching.",
    );
  const picker = document.createElement("dialog");
  picker.className = "stack sync-warning";
  picker.setAttribute("aria-label", "Switch workspace");
  document.body.append(picker);
  picker.onclose = () => picker.remove();
  if ([...commentDrafts.values()].some((text) => text.trim())) {
    picker.innerHTML = `<h2>Switch workspace</h2>
      <p id="comment-warning">You have unposted comments. Check My work → Drafts before leaving this workspace.</p>
      <div class="wrap"><button type="button" class="border" autofocus>Stay here</button>
      <button type="button" class="ghost">Continue</button></div>`;
    picker.setAttribute("aria-describedby", "comment-warning");
    const [stay, proceed] = picker.querySelectorAll("button");
    stay.onclick = () => picker.close();
    proceed.onclick = () => {
      picker.removeAttribute("aria-describedby");
      workspaceChoices(picker);
      layoutReview(picker);
      picker.querySelector("a, input").focus();
    };
  } else workspaceChoices(picker);
  openReview(picker);
}
function workspaceChoices(picker) {
  picker.innerHTML = `<div class="bar"><h2>Switch workspace</h2><button type="button" aria-label="Close">Close</button></div>
 <p>Each workspace keeps its own tasks, preferences and conversations.</p>
 ${macBoardLink()}
 ${session.personal ? '<a href="/">' + (macAgent() ? "Connect to a local server" : "Open password-protected workspace") + '</a>' :
   session.local ? '<a href="/?personal">' + (window.veritasServerWindow ? "Open this port’s separate browser board" : "Open personal board in this browser") + '</a>' :
   window.veritasServerWindow ? "" : "<small>Use your local installation for personal work.</small>"}
 <form class="stack"><label class="field">Team address<input name="host" required autocomplete="off" placeholder="machine.example.ts.net"></label>
 <small>Use the private address provided by your team owner. You’ll sign in there.</small>
 <p role="alert" class="danger"></p><button class="primary">Open team workspace</button></form>`;
  picker.querySelector("button").onclick = () => picker.close();
  if (macAgent() || window.veritasServerWindow)
    picker.querySelectorAll("a").forEach(link => link.addEventListener("click", () => picker.close()));
  picker.querySelector("form").onsubmit = (e) => {
    e.preventDefault();
    const host = e.target.elements.host.value
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, "")
      .replace(/\/$/, "");
    if (
      !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host) ||
      host.split(".").some(label => label.length > 63 || label.startsWith("-") || label.endsWith("-")) ||
      host === location.host
    ) {
      picker.querySelector("[role=alert]").textContent =
        "Enter a different private Tailscale hostname.";
      return;
    }
    if (macAgent() || window.veritasServerWindow) picker.close();
    location.assign("https://" + host + "/");
  };
}

function mentionControl() {
  const agents = viewer() ? [] : taskAgents(task()).filter((a) => a.handle);
  if ((!teamBoard() && !agents.length) || viewer()) return "";
  const people = db.accounts.filter(
    (a, i) => i !== me && a.username && assignments.eligible(a, "watchers"),
  );
  if (!people.length && !agents.length) return "";
  return `<select class="mention" aria-label="Mention a teammate" data-change="mention"><option value="">@ Mention</option>${people.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} · @${esc(a.username)}</option>`).join("")}${agents.map((a) => `<option value="${a.id}">${esc(a.name)} · @${esc(a.handle)}</option>`).join("")}</select>`;
}
/** Agents that can work in this task's project now. */
function taskAgents(t) {
  return t ? (session.agents ?? []).filter((a) => a.projects.includes(t.p)) : [];
}
/** Asking an agent for help never makes it the owner or reviewer. */
function agentControl(t) {
  if (session.personal || !session.agents) return "";
  const kinds = { work: "Work on this", review: "Review this" };
  const asked = session.agents.flatMap((a) =>
    a.tasks.filter((x) => x.task === t.id).map((x) => ({ ...x, agent: a })));
  const options = (kind) => taskAgents(t)
    .filter((a) => !a.tasks.some((x) => x.task === t.id && x.kind === kind))
    .map((a) => `<option value="${kind}:${a.id}">${esc(a.name)}</option>`).join("");
  const choices = t.s === 3 ? "" : Object.entries(kinds)
    .map(([kind, label]) => [label, options(kind)])
    .filter(([, list]) => list)
    .map(([label, list]) => `<optgroup label="${label}">${list}</optgroup>`).join("");
  if (!asked.length && !choices) return "";
  return `<div class="prop">Agents${choices ? `<select data-change="askAgent" aria-label="Ask an agent"><option value="">Ask an agent</option>${choices}</select>` : ""}</div>${asked.map(({ agent, kind }) => `<div class="wrap" data-asked="${agent.id}"><span class="grow">${esc(agent.name)} <small>${kind === "work" ? "Working on this" : "Asked to review"}</small></span>${ib(`releaseAgent:${kind}:${agent.id}`, `Stop asking ${esc(agent.name)}`, "X")}</div>`).join("")}`;
}
async function askAgent(action, kind, agent, control) {
  if (saving || queued) return toast("Wait for changes to save.");
  const t = task();
  control.disabled = true;
  try {
    await api("agents", { action, agent, kind, task: t.id });
    control.blur();
    // An open Chat keeps its draft while this panel updates.
    await syncWorkspace({ savedControl: control });
    toast(action === "assign" ? "Agent notified" : "Request removed");
  } catch (e) {
    control.disabled = false;
    if (control.matches("select")) control.value = "";
    if (!ending) toast(e.message);
  }
}
function insertMention(select) {
  const agent = taskAgents(task()).find((a) => a.id === select.value);
  const person = db.accounts.find((a) => a.id === select.value);
  select.value = "";
  if (viewer() || (!agent && (!person || !assignments.eligible(person, "watchers")))) return;
  const input = select
    .closest("section")
    .querySelector("[data-form=comment] input");
  const prefix = input.value.slice(0, input.selectionStart);
  input.setRangeText(
    (prefix && !/\s$/.test(prefix) ? " " : "") + "@" + (agent?.handle ?? person.username) + " ",
    input.selectionStart,
    input.selectionEnd,
    "end",
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}
function notificationPreferences() {
  if (!teamBoard()) return "";
  const groups = {
    mentions: "Mentions",
    assignments: "Assignments, handoffs and review requests",
    updates: "Comments, task chat and other updates",
  };
  return `<section class="stack"><h3>Task notifications</h3><p>Choose which updates appear in your Inbox. Mute an individual task in its Overview. These choices leave existing notifications and chat read markers alone.</p>
  ${Object.entries(groups)
    .map(
      ([key, label]) =>
        `<label class="check"><input type="checkbox" role="switch" data-change="delivery:${key}" ${db.quiet?.includes(key) ? "" : "checked"}>${label}</label>`,
    )
    .join("")}</section>`;
}
const noticeLabels = {
  mention: "Mentioned you",
  unblocked: "Dependencies cleared",
  assignment: "Assignment",
  review: "Review requested",
  handoff: "Handoff updated",
  comment: "New comment",
  chat: "Task chat",
  update: "Task updated",
};
function notificationRows(tasks, read = false, snoozed=false) {
  const notices = new Map(db.notices?.map((n) => [n.task, n]));
  return tasks
    .map((t) => {
      const notice = notices.get(t.id);
      const actor = db.accounts.find(
        (a) => a.id === notice?.actor && a.role !== "removed",
      );
      const reason = noticeLabels[notice?.reason] || "Task updated";
      return (
        '<div class="alert-row">' +
        btn(
          "notice:" + t.id,
          `<span class="grow"><b>${esc(t.title)}</b><small>${esc(reason)}${notice?.agent ? " · " + esc(notice.agent) : actor ? " · " + esc(actor.name) : ""}</small><small>VK-${t.id} · ${esc(db.projects[t.p])}</small></span>`,
          "",
          "item task-alert",
        ) +
        (read?"":btn("snooze:"+t.id,snoozed?"Unsnooze":"Snooze 1h","","muted"))+
        ib(
          (read ? "unreadNotice:" : "readNotice:") + t.id,
          (read ? "Mark unread" : "Mark read") + " · VK-" + t.id,
          read ? "Undo2" : "Check",
        ) +
        "</div>"
      );
    })
    .join("");
}
let notificationOrigin;
function inboxTrigger() {
  return compactScreen.matches ? $(".bell") : $('aside [data-a="go:inbox"]');
}
function inboxButton() {
  if (!teamBoard()) return "";
  const count = unread().length;
  return (
    '<button class="icon bell mobile" data-a="bell" aria-haspopup="dialog" aria-label="Inbox, ' +
    count +
    ' unread" title="Inbox">' +
    I("Bell") +
    (count
      ? '<b aria-hidden="true" class="chat-unread">' + count + "</b>"
      : "") +
    "</button>"
  );
}
function inboxContent() {
  const fresh = unread(), later=unread(true);
  const seen = (db.notices ?? [])
    .filter((n) => !db.alerts.includes(n.task))
    .map((n) =>
      db.tasks.find(
        (t) =>
          t.id === n.task && t.p === n.project && taskLinks.visibleTask(db, t),
      ),
    )
    .filter(Boolean);
  return (
    (fresh.length
      ? btn("read", "Mark all read", "CheckCheck", "blue") +
        notificationRows(fresh)
      : empty("No unread notifications.")) +
    (later.length?"<h3>Snoozed</h3>"+notificationRows(later,false,true):"")+
    (seen.length ? "<h3>Read</h3>" + notificationRows(seen, true) : "")
  );
}
function showInbox() {
  const panel = document.createElement("dialog");
  panel.className = "alert-panel";
  panel.setAttribute("aria-labelledby", "alert-heading");
  panel.innerHTML =
    '<div class="bar"><h2 id="alert-heading" class="grow">Inbox</h2>' +
    ib("dismissInbox", "Close Inbox", "X") +
    '</div><div role="status"></div><div class="alert-list">' +
    inboxContent() +
    "</div>";
  panel.onclose = () => {
    panel.remove();
    if (document.activeElement === document.body)
      inboxTrigger()?.focus({ preventScroll: true });
  };
  document.body.append(panel);
  openReview(panel);
}
function updateRead(id, read) {
  const ids = new Set(db.alerts);
  if (id === null) for (const t of unread()) ids.delete(t.id);
  else if (read) ids.delete(id);
  else ids.add(id);
  db.alerts = [...ids];
  save("inbox");
  render();
  const panel = $(".alert-panel[open] .alert-list");
  if (panel) panel.innerHTML = inboxContent();
  if (id === null) return (panel || app).querySelector(".task-alert")?.focus();
  (panel || app).querySelector('[data-a="notice:' + id + '"]')?.focus();
}
async function followNotice(n) {
  const trigger =
      document.querySelector(".alert-panel[open]") ||
      app.querySelector(".task-alert"),
    source = page,
    start = id;
  const project = db.tasks.find((t) => t.id === n)?.p;
  await savingDone;
  if (failed || !trigger?.isConnected) return;
  let state;
  try {
    state = await api("state");
  } catch {
    const panel = $(".alert-panel[open]");
    if (panel)
      panel.querySelector("[role=status]").textContent =
        "Cannot check this task. Try again.";
    else toast("Cannot check this task. Try again.");
    return;
  }
  if (trigger instanceof HTMLDialogElement && !trigger.open) return;
  if (!trigger?.isConnected || source !== page || start !== id) return;
  if (
    state.login ||
    state.workspace !== session.workspace ||
    state.accounts[state.slot]?.id !== session.accounts[me].id ||
    state.slot !== me
  )
    return leaveSession();
  const target = state.shared?.tasks.find((t) => t.id === n);
  const allowed =
    taskLinks.visibleTask(state.shared, target) &&
    target.p === project &&
    (state.prefs.alerts.includes(n) ||
      state.prefs.notices?.some((r) => r.task === n && r.project === project));
  const panel = $(".alert-panel[open]");
  panel?.close();
  if (
    !allowed ||
    state.revision !== session.revision ||
    state.version !== session.version
  ) {
    await syncWorkspace();
    return toast(
      allowed
        ? "Inbox changed. Open the notification again."
        : "This task is no longer available.",
    );
  }
  if (panel && page === "task" && n !== id && !notificationOrigin)
    notificationOrigin = {
      id,
      taskSection,
      drawerExpanded,
      props,
      scroll: scrollY,
    };
  openTask(n);
}
function returnFromNotice() {
  const prior = notificationOrigin;
  notificationOrigin = null;
  if (
    !taskLinks.visibleTask(
      db,
      db.tasks.find((t) => t.id === prior.id),
    )
  )
    return action("back");
  ({ id, taskSection, drawerExpanded, props } = prior);
  render();
  inboxTrigger()?.focus({ preventScroll: true });
  scrollTo(0, prior.scroll);
}

customElements.define(
  "vk-policy",
  class extends HTMLElement {
    connectedCallback() {
      const accounts = db.accounts
        .map((a, i) =>
          a.role === "removed"
            ? ""
            : '<option value="' +
              i +
              '">' +
              esc(a.name + " · @" + a.username + " · " + roleLabels[a.role]) +
              "</option>",
        )
        .join("");
      const actions = Object.entries(accessPolicy.actions)
        .map(([k, v]) => '<option value="' + k + '">' + esc(v) + "</option>")
        .join("");
      const tasks = activeTasks()
        .filter((t) => !t.bin)
        .map(
          (t) =>
            '<option value="' +
            t.id +
            '">' +
            esc("VK-" + t.id + " · " + t.title + " · " + db.projects[t.p]) +
            "</option>",
        )
        .join("");
      this.innerHTML =
        '<details class="policy-preview"><summary>Compare permissions</summary><div class="stack"><p>Preview only. Changing a selection here leaves access and task assignments unchanged.</p>' +
        '<label class="field">Action<select data-operation>' +
        actions +
        "</select></label>" +
        '<label class="field">Task<select data-target>' +
        (tasks || '<option value="">No active tasks</option>') +
        "</select></label>" +
        '<label class="field">Compare with<select data-actor>' +
        accounts +
        '<option value="agent">Agent token</option></select></label>' +
        '<div class="stack" aria-live="polite"></div></div></details>';
      const actor = this.querySelector("[data-actor]");
      actor.value = "agent";
      this.onchange = () => this.draw();
      this.draw();
    }
    selection() {
      if (!this.querySelector("details").open) return;
      const fields = [...this.querySelectorAll("select")];
      return {
        values: fields.map((el) => el.value),
        focus: fields.indexOf(document.activeElement),
      };
    }
    restore({ values, focus }) {
      const fields = [...this.querySelectorAll("select")];
      if (
        fields.some(
          (el, i) => ![...el.options].some((opt) => opt.value === values[i]),
        )
      ) {
        toast("The selection changed. Choose a task and account again.");
        return;
      }
      fields.forEach((el, i) => (el.value = values[i]));
      this.querySelector("details").open = true;
      this.draw();
      fields[focus]?.focus({ preventScroll: true });
    }
    draw() {
      const action = this.querySelector("[data-operation]").value;
      const taskField = this.querySelector("[data-target]");
      const scoped = action === "approve" || action === "complete";
      taskField.parentElement.hidden = !scoped;
      const t = scoped
        ? db.tasks.find((t) => String(t.id) === taskField.value)
        : null;
      const choice = this.querySelector("[data-actor]").value;
      const slot = choice === "agent" ? "agent" : Number(choice);
      const row = (i) => {
        const result = accessPolicy.policyFor(db, i, action, t);
        const who =
          i === "agent"
            ? "Agent token"
            : (i === me ? "You" : db.accounts[i].name) +
              " · " +
              roleLabels[db.accounts[i].role];
        return (
          '<div data-verdict="' +
          i +
          '"><b>' +
          esc(who + " · " + result.decision) +
          "</b><br><small>" +
          esc(result.source) +
          "</small><p>" +
          esc(result.reason) +
          "</p></div>"
        );
      };
      const scope = t
        ? esc(db.projects[t.p]) +
          " · VK-" +
          t.id +
          "<br>Eligible reviewer · " +
          esc(accessPolicy.reviewerLabel(db, t))
        : scoped
          ? "No active task"
          : "Current workspace";
      const link = t
        ? btn("open:" + t.id, "Open task", "ArrowUpRight", "border")
        : !scoped &&
            action !== "summary" &&
            accessPolicy.workspaceActionAllowed(db.accounts[me].role, action)
          ? btn(
              "policySettings:" + action,
              action === "issueToken"
                ? "API token settings"
                : "Member settings",
              "ArrowUpRight",
              "border",
            )
          : "";
      this.querySelector("[aria-live]").innerHTML =
        "<div>" +
        scope +
        "</div>" +
        row(me) +
        (slot !== me ? row(slot) : "") +
        (link ? "<div>" + link + "</div>" : "");
    }
  },
);

function confirmBrowserExit(record, list) {
  const panel = document.createElement("dialog");
  panel.className = "sync-warning stack compare";
  panel.setAttribute("aria-labelledby", "exit-title");
  panel.innerHTML = `<h2 id="exit-title">${record ? "End browser session?" : "Sign out here?"}</h2>
  <p>${record ? esc(record.client) + " · @" + esc(record.username) + " · " + esc(new Date(record.last).toLocaleString()) : "You’ll need your password to return."}</p>
  <p>Other sessions will stay signed in.</p>
  <div class="wrap"><button class="danger border" data-confirm-exit>${record ? "End session" : "Sign out"}</button><button autofocus>Cancel</button></div>`;
  document.body.append(panel);
  panel.onclose = () => panel.remove();
  const [yes, no] = panel.querySelectorAll("button");
  no.onclick = () => panel.close();
  yes.onclick = async () => {
    yes.disabled = true;
    if (record) {
      try {
        await api("revoke-browser", { id: record.id });
        toast("Browser signed out.");
      } catch (error) {
        toast(error.message);
      }
      if (list.isConnected) await list.refresh();
    } else await teamAction("logout");
    panel.close();
  };
  openReview(panel);
}
class BrowserList extends HTMLElement {
  preserveView() {
    if (!this.querySelector("details")?.open) return;
    const focused = this.contains(document.activeElement) && document.activeElement;
    return () => {
      const next = document.querySelector("vk-browsers");
      if (!next) return;
      // Keep the selected session and its stable ID. Refresh the policy text.
      this.querySelector("p").replaceWith(next.querySelector("p"));
      next.replaceWith(this);
      if (focused) focused.focus({ preventScroll: true });
    };
  }
  connectedCallback() {
    if (this.querySelector("details")) return;
    this.innerHTML = `<details><summary>Browser sessions</summary><div class="stack">
   <p>${session.remoteLogin ? "Private HTTPS sign-in is enabled for this team." : "Remote sign-in is disabled. Use the host browser at the local address."} Ending a browser session leaves API tokens active. VERITAS 7 does not pair devices.</p>
   <div class="wrap"><button class="border">Refresh sessions</button></div>
   <div class="stack" data-list></div></div></details>`;
    const panel = this.querySelector("details");
    panel.ontoggle = () => {
      if (panel.open) this.refresh();
    };
    this.querySelector("button").onclick = () => this.refresh();
  }
  async refresh() {
    const token = (this.token = {});
    const list = this.querySelector("[data-list]");
    list.textContent = "Checking sessions…";
    try {
      const rows = await api("browsers", {});
      if (this.token !== token || !this.isConnected) return;
      list.innerHTML = rows
        .sort((a, b) => Number(b.current) - Number(a.current))
        .map(
          (r, i) => `<div class="note">
      <strong>${esc(r.client)}${r.current ? " · This browser" : ""}</strong>
      <span>@${esc(r.username)}</span>
      <small>Last active · ${esc(new Date(r.last).toLocaleString())}</small>
      <small>Expires · ${esc(new Date(r.expires).toLocaleString())}</small>
      ${r.current ? "" : `<div><button class="border" data-end="${i}">End session</button></div>`}</div>`,
        )
        .join("");
      list
        .querySelectorAll("button")
        .forEach(
          (b) =>
            (b.onclick = () => confirmBrowserExit(rows[b.dataset.end], this)),
        );
    } catch (error) {
      if (this.token === token) list.textContent = error.message;
    }
  }
}
customElements.define("vk-browsers", BrowserList);

customElements.define("vk-local-readers", class extends HTMLElement {
  connectedCallback() {
    this.innerHTML = '<div class="stack"><h2 class="sectionhead">Local change readers</h2><p>Readers can see change records for every project. They cannot edit tasks or run agents.</p><div class="wrap"><button type="button" class="border" data-list>View readers</button></div><p role="status"></p><div class="stack" data-readers></div></div>';
    const workspace = session.workspace;
    const list = this.querySelector("[data-readers]");
    const message = this.querySelector("[role=status]");
    const refresh = this.querySelector("[data-list]");
    const call = (data) => api("connections/reader", { workspace, version: 1, ...data });
    const update = async (action) => {
      if (!localProviderOwner() || workspace !== session.workspace || refresh.disabled) return;
      refresh.disabled = true;
      list.replaceChildren();
      message.textContent = "Checking readers…";
      try {
        if (action) await call(action);
        const { readers, readersPaused } = await call({ manage: "list" });
        if (!this.isConnected || workspace !== session.workspace) return;
        message.textContent = readersPaused ? "All local readers are paused." : readers.length ? "Readers with current access" : "No readers connected.";
        refresh.textContent = "Refresh readers";
        function option(container, text, data) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "border";
          button.textContent = text;
          button.onclick = () => update(data);
          container.append(button);
        }
        const row = document.createElement("div");
        row.className = "wrap";
        option(row, readersPaused ? "Resume all readers" : "Pause all readers", { manage: readersPaused ? "resumeAll" : "pauseAll" });
        list.append(row);
        for (const reader of readers) {
          const item = document.createElement("section");
          item.className = "stack section";
          item.innerHTML = '<h3></h3><p></p><small></small><div class="wrap"></div>';
          item.querySelector("h3").textContent = "Reader " + reader.id.slice(0, 8) + (reader.paused ? " · Paused individually" : "");
          item.querySelector("p").textContent = reader.remaining + " requests left · Expires " + new Date(reader.expires).toLocaleTimeString();
          item.querySelector("small").textContent = "Read-only fields · " + reader.fields.join(", ");
          const actions = item.querySelector(".wrap");
          if (!readersPaused) option(actions, reader.paused ? "Resume reader" : "Pause reader", { manage: reader.paused ? "resume" : "pause", id: reader.id });
          option(actions, "Disconnect reader", { disconnect: reader.id });
          list.append(item);
        }
      } catch {
        message.textContent = "Could not confirm reader access. Refresh the list before trying again.";
      } finally {
        refresh.disabled = false;
      }
    };
    refresh.onclick = () => update();
  }
});

customElements.define("vk-callers", class extends HTMLElement {
  connectedCallback() {
    if(this.sameScope?.())return;
    const scope=()=>JSON.stringify([session.workspace,db.accounts[me].id,db.projects,db.archived]);
    const initial=scope();
    this.sameScope=()=>localProviderOwner() && initial===scope();
    this.innerHTML = `<section class="stack">
      <h2 class="sectionhead">Local task requests</h2>
      <p>Review requests from connected apps before they change your project.</p>
      <div class="wrap"><button type="button" class="border">View connections</button></div>
      <p role="status"></p><div class="stack" data-results></div></section>`;
    const workspace = session.workspace;
    const message = this.querySelector('[role="status"]');
    const list = this.querySelector("[data-results]");
    const refresh = this.querySelector("button");
    const inbox=this.hasAttribute("data-inbox");
    if(inbox){
      const heading = this.querySelector("h2");
      heading.classList.remove("sectionhead");
      heading.textContent = "Approval requests";
      this.querySelector("p").remove();
      refresh.textContent="View requests";
    }
    const ready = () => this.isConnected && workspace === session.workspace && localProviderOwner();
    const call = (command, params = {}) => api("connections/owner", { workspace, version: 1, command, ...params });
    const run = async (job) => {
      if (!ready() || refresh.disabled) return;
      refresh.disabled = true;
      const locked=list.querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled");
      locked.forEach(el => el.disabled = true);
      message.textContent = "";
      try {
        await job();
      } catch (error) {
        message.textContent = error.message + " Refresh connections to check the current status.";
      } finally {
        locked.forEach(el => el.disabled = false);
        refresh.disabled = false;
      }
    };
    function button(parent, text, fn, style = "border") {
      const el = document.createElement("button");
      el.type = "button";
      el.className = style;
      el.textContent = text;
      el.onclick = () => run(fn);
      parent.append(el);
    }
    function controls(parent) {
      const row = document.createElement("div");
      row.className = "wrap";
      parent.append(row);
      return row;
    }
    async function shareFile(parent,grantId,job,back) {
      const item=await call("files",{grantId,job});
      if(!ready())return;
      parent.replaceChildren();
      const heading=document.createElement("h3");
      heading.textContent="Share one file with "+item.caller;
      const note=document.createElement("p");
      note.textContent=item.files.length
        ? "The app can download the selected file from VK-"+item.task+" until its code expires or you stop sharing. Copies already downloaded stay with the app."
        : "VK-"+item.task+" has no files or approved result to share.";
      parent.append(heading,note);
      for(const file of item.files){
        const row=controls(parent);
        const label=document.createElement("span");
        label.textContent=(file.output?"Approved result · ":"")+file.name+" · "+file.size+" bytes";
        row.append(label);
        if(item.shared===file.fingerprint)row.append("Shared");
        else button(row,item.shared?"Replace shared file":"Share file",async()=>{
          await call("shareFile",{grantId,job,fingerprint:file.fingerprint,previous:item.shared});
          await shareFile(parent,grantId,job,back);
        });
      }
      const actions=controls(parent);
      if(item.shared)button(actions,"Stop sharing",async()=>{
        await call("withdrawFile",{grantId,job});
        await shareFile(parent,grantId,job,back);
      });
      button(actions,"Back to requests",back);
      parent.querySelector("button")?.focus();
    }
    function requestDetails(parent, source, id) {
      const details = document.createElement("details");
      details.className = "project-guide";
      const summary = document.createElement("summary");
      summary.innerHTML = "Request details " + I("ChevronDown");
      const info = document.createElement("p");
      info.textContent = "Source · " + source + "\nRequest attempt · " + id;
      details.append(summary, info);
      parent.append(details);
    }
    function briefCode(item, reply) {
      if (!ready()) return;
      message.textContent = "Approved. Start the worker to check the brief.";
      const box = document.createElement("section");
      box.className = "stack";
      box.innerHTML = `<h3>${esc(item.worker)} · VK-${item.task} · Edition ${item.brief.edition}</h3>
        <p>Run this command on the server from the folder containing brief-worker.py. Paste the worker code when prompted.</p>
        <code class="delivery-copy"></code>
        <label class="field">Worker code<input type="password" autocomplete="off" readonly></label>
        <small>This code appears only here. Keep it private. It expires at ${esc(new Date(reply.deadline).toLocaleTimeString())}.</small>`;
      box.querySelector("code").textContent = "python3 brief-worker.py " + (location.port || (location.protocol === "https:" ? "443" : "80")) + " " + workspace;
      const secret = box.querySelector("input");
      secret.value = reply.workerCode;
      const actions = controls(box);
      button(actions, "Copy code", async () => {
        try {
          await navigator.clipboard.writeText(secret.value);
          message.textContent = "Worker code copied.";
        } catch {
          message.textContent = "Copy failed. Show the code and copy it by hand.";
        }
      }, "primary");
      button(actions, "Show code", () => {
        secret.type = secret.type === "password" ? "text" : "password";
        toggle.textContent = secret.type === "password" ? "Show code" : "Hide code";
        secret.select();
      }, "");
      const toggle = actions.lastElementChild;
      button(actions, "Done", () => load());
      list.replaceChildren(box);
      actions.firstElementChild.focus();
    }
    async function review(parent, grantId, job, back) {
      const item = await call("preview", { grantId, job });
      if (!ready()) return;
      parent.replaceChildren();
      const text = document.createElement("p");
      text.textContent = item.caller + " → " + (item.destination || "Project unavailable") + " · Revision " + item.revision;
      const title = document.createElement("h3");
      title.textContent = item.title;
      const body = document.createElement("p");
      body.textContent = item.desc || "";
      body.style.whiteSpace = "pre-wrap";
      const identity = document.createElement("small");
      identity.textContent = "This request identifies the app only. No individual sender was verified.";
      parent.append(text, identity);
      requestDetails(parent, item.caller, job);
      let reviewers, due;
      if(item.quorum){
        title.textContent="VK-"+item.task+" · "+item.title;
        body.textContent=item.quorum.question;
        parent.append(title,body);
        if(!item.stale&&!item.quorum.blocked){
          const details=document.createElement("details");
          details.className="project-guide";
          const summary=document.createElement("summary");
          summary.innerHTML="Result and checks "+I("ChevronDown");
          const output=document.createElement("p");
          output.className="delivery-copy";
          output.textContent=item.quorum.output;
          const checks=document.createElement("ul");
          for(const label of item.quorum.checks){
            const li=document.createElement("li");
            li.textContent=label;
            checks.append(li);
          }
          details.append(summary,output,checks);
          parent.append(details);
          const {humanSeats,replyDeadline}=await import("./round-panel.js");
          if(!ready())return;
          const selection=document.createElement("div");
          selection.className="stack";
          selection.innerHTML=humanSeats(item.quorum.choices)+replyDeadline();
          reviewers=selection.querySelectorAll("select");
          due=selection.querySelector("input");
          parent.append(selection);
        }
      } else if(item.previous){
        const task=document.createElement("h3");
        task.textContent="VK-"+item.task+" · "+item.previous.title;
        parent.append(task);
        for (const [key, value] of Object.entries(item.patch)) {
          const section=document.createElement("section");
          section.className="section stack";
          const field=document.createElement("h3");
          field.textContent=key==="title"?"Title":"Description";
          section.append(field);
          const print=(caption,text)=>{
            const label=document.createElement("strong");
            label.textContent=caption;
            const copy=document.createElement("p");
            copy.className="delivery-copy";
            copy.style.whiteSpace="pre-wrap";
            copy.textContent=text || "Empty";
            section.append(label,copy);
          };
          if(item.stale && item.baseline && item.baseline[key]!==item.previous[key])
            print("When requested",item.baseline[key]);
          print("Current",item.previous[key]);
          print("Proposed",value);
          parent.append(section);
        }
      } else if (item.worker && !item.brief) {
        title.textContent = "VK-" + item.task + " · Brief unavailable";
        body.textContent = "This edition can no longer be shared with " + item.worker + ".";
        parent.append(title, body);
      } else if (item.brief) {
        const brief = item.brief;
        title.textContent = "VK-" + item.task + " · " + item.title + " · Edition " + brief.edition;
        body.textContent = item.worker + " reads only the fields below. It cannot use tools or edit the task. It returns only the names of missing fields.";
        parent.append(title, body);
        const show = (heading, fields) => {
          const section = document.createElement("section");
          section.className = "section stack";
          const name = document.createElement("h3");
          name.textContent = heading;
          section.append(name);
          for (const [label, value] of fields) {
            const line = document.createElement("p");
            line.className = "delivery-copy";
            const key = document.createElement("strong");
            key.textContent = label;
            line.append(key, document.createElement("br"), value || "Missing");
            section.append(line);
          }
          parent.append(section);
        };
        show("Brief", [["Audience", brief.audience], ["Problem", brief.problem],
          ["Promise", brief.promise], ["Exclusions", brief.exclusions]]);
        brief.outcomes.forEach((outcome, i) => show("Outcome " + (i + 1), [
          ["Outcome", outcome.label], ["How to check it", outcome.proof], ["Who will verify it?", outcome.verifier],
        ]));
      } else if(item.demo){
        title.textContent="VK-"+item.task+" · "+item.title;
        const scene=document.createElement("section");
        scene.className="section stack";
        const heading=document.createElement("h3");
        const {caption,expected,theme}=item.demo;
        heading.textContent=(item.demo.scene==="review"?"Send to review":"Open Skills")+" · "+(theme==="dark"?"Dark":"Light");
        body.textContent=item.demo.scene==="review"?"Send the sample task “Check launch pricing” to review.":caption;
        const outcome=document.createElement("p");
        outcome.textContent="Expected result — "+expected;
        scene.append(heading,body,outcome);
        const destination=document.createElement("p");
        destination.textContent="Chrome on the team server records a sample workspace. VERITAS checks the result before attaching the video and chapter to this task. The requesting app cannot download the video.";
        parent.append(title,scene,destination);
      } else if(item.guide || item.prd){
        body.textContent=item.prd ? "Product requirements · Draft" : "Tutorial for "+item.guide.audience;
        parent.append(title,body);
        for(const field of (item.prd ?? item.guide).sections){
          const section=document.createElement("section");
          section.className="section stack";
          const heading=document.createElement("h3");
          heading.textContent=field.title;
          const copy=document.createElement("p");
          copy.className="delivery-copy";
          copy.style.whiteSpace="pre-wrap";
          copy.textContent=field.text;
          section.append(heading,copy);
          parent.append(section);
        }
      } else parent.append(title,body);
      if(item.executor){
        const agent=document.createElement("p");
        agent.textContent="Task agent · "+item.executor+". Creating the task sends no message.";
        parent.append(agent);
      }
      const terms=document.createElement("p");
      terms.textContent="No charge · Expires "+new Date(item.expires).toLocaleString()+". The app receives the task number, revision and your decision. No task content is returned.";
      if(item.quorum) terms.textContent="No charge · Expires "+new Date(item.expires).toLocaleString()+". The app receives your reason and the request status. Review responses stay private.";
      if (item.worker) terms.textContent = "No charge · Expires " + new Date(item.expires).toLocaleString() + ". The app receives your reason, the status and the check result.";
      parent.append(terms);
      const reason=document.createElement("label");
      reason.className="field";reason.textContent="Reason shared with "+item.caller;
      const note=document.createElement("textarea");note.rows=2;note.required=true;note.maxLength=500;reason.append(note);
      if(item.workflow){
        const description=document.createElement("p");
        description.textContent=item.workflow.name+" · Version "+item.workflow.version;
        const steps=document.createElement("ol");
        for(const step of item.workflow.steps){
          const li=document.createElement("li");li.textContent=step;steps.append(li);
        }
        parent.append(description);
        if(item.workflow.steps.length) parent.append(steps);
      }
      parent.append(reason);
      const actions = controls(parent);
      const decide = async (command) => {
        if(!note.value.trim()){message.textContent="Give the app a reason for your decision.";note.focus();return;}
        let quorum;
        if(item.quorum&&command==="accept"){
          const seats=Array.from(reviewers,pick=>pick.value);
          const deadline=new Date(due.value).getTime();
          if(!seats[0]||!seats[1]||seats[0]===seats[1]){
            message.textContent="Choose two different reviewers.";
            reviewers[seats[0]?1:0].focus();
            return;
          }
          if(!(deadline>Date.now())){
            message.textContent="Choose a future deadline.";
            due.focus();
            return;
          }
          quorum={seats,deadline};
        }
        const reply = await call(command, { grantId, job, revision: item.revision,reason:note.value.trim(),quorum });
        if (item.brief && command === "accept") {
          if (reply.status === "running" && reply.workerCode) return briefCode(item, reply);
          await load();
          message.textContent = "Check the request in Settings → Access before trying again.";
          return;
        }
        await load();
        if(item.demo && command==="accept"){
          message.textContent = reply.status==="running"
            ? inbox ? "Recording started. Check the connection in Settings → Access." : "Recording started. Choose View requests to check the result."
            : reply.status==="succeeded" ? "Recording saved on VK-"+item.task+"."
            : "Check the recording status in View requests before trying again.";
          return;
        }
        message.textContent = reply.status === "succeeded" ? (item.quorum ? "Review opened. Check responses in Results." : item.previous ? "Task updated." : "Task created.") : command==="return"?"Returned for changes.":"Request rejected.";
      };
      if (item.workflowBlocked) message.textContent = "The procedure changed. Return or reject this request. To use the new version, create a new connection.";
      else if (item.stale) message.textContent = "The project changed. Ask the app for a new request.";
      else if (item.brief) {
        message.textContent = "Check the edition before sharing it. After approval, start the worker within five minutes or before access expires, whichever comes first.";
        button(actions, "Approve brief check", () => decide("accept"), "primary");
      }
      else if(item.quorum){
        message.textContent=item.quorum.blocked||"Choose two people to check the result. You can take one seat. You make the final decision.";
        if(!item.quorum.blocked) button(actions,"Start round",()=>decide("accept"),"primary");
      } else if(item.demo){
        message.textContent="Check the scene and destination before recording.";
        button(actions,"Record demo",()=>decide("accept"),"primary");
      } else {
        message.textContent = item.workflow ? "This creates a task with the steps below. No agent runs." : item.prd ? "Creating the task saves your draft in Plan. You can edit it before submitting it for review." : item.guide ? "Review the draft. Creating the task saves it in Results." : item.previous ? "Review the changes before updating this task." : "Review the task before adding it to the project.";
        button(actions, item.prd?"Create task with brief":item.guide?"Create task with guide":item.workflow?"Start workflow":item.previous ? "Update task" : "Create task", () => decide("accept"), "primary");
      }
      button(actions, "Return for changes", () => decide("return"));
      button(actions, "Reject", () => decide("reject"));
      button(actions, "Back", back ?? (()=>load()), "");
      (reviewers?.[0]??actions.querySelector("button")).focus();
    }
    async function requests(parent, grantId, before, app) {
      const kind = app.action;
      const { entries, next } = await call("requests", { grantId, before });
      if (!ready()) return;
      parent.replaceChildren();
      message.textContent = entries.length ? "Requests for this connection" : "No requests yet.";
      const reload=()=>requests(parent,grantId,before,app);
      const webhookWorkflows = () => (db.workflows ?? []).filter(item => !item.archived && item.editions.at(-1).trigger === "webhook");
      if (!before && app.source && app.state === "active" && !app.pausedAll && webhookWorkflows().length) {
        button(controls(parent), "Watch for approved webhook", async () => {
          const { openAutomation } = await import("./automation-editor.js");
          if (!ready()) return;
          show("Webhook workflows", '<div class="library-form stack"><p>Choose a saved workflow for the next request you approve from this connection.</p><div data-watch-workflows class="wrap"></div></div>');
          const choices = screens.at(-1).content.querySelector("[data-watch-workflows]");
          for (const record of webhookWorkflows()) {
            const choice = document.createElement("button");
            choice.type = "button";
            choice.className = "border";
            choice.textContent = record.editions.at(-1).name;
            choice.onclick = () => {
              const latest = webhookWorkflows().find(item => item.id === record.id);
              if (latest) openAutomation(undefined, { source: "webhook-watch", record: latest, project: Number(app.project), watchGrant: grantId });
              else toast("This workflow is unavailable.");
            };
            choices.append(choice);
          }
        });
      }
      for (const row of entries) {
        const line = controls(parent);
        const label = document.createElement("span");
        if (kind === "review.read") {
          label.textContent = "Attempt " + row.id + " · " + row.status;
          const estimate = Number.isSafeInteger(row.cents) ? row.cents + " cents" : "unknown";
          const cost = document.createElement("small");
          cost.textContent = "Estimate " + estimate + " · See Results for reported charges.";
          line.append(label, cost);
          continue;
        }
        label.textContent = row.requestKey + " · " + row.status;
        line.append(label);
        requestDetails(line, app.caller, row.id);
        if (["pending approval","queued"].includes(row.status))
          button(line,"Review request",()=>review(parent,grantId,row.id,reload));
        const receipt = /^VK-(\d+)@\d+$/.exec(row.result);
        if (kind === "brief.review") {
          label.textContent = row.requestKey + " · VK-" + row.task + " · Edition " + row.briefEdition + " · " + row.status;
          if (row.status === "succeeded") label.textContent += " · " + row.result;
          if (row.status === "running") {
            label.textContent += " · Due " + new Date(row.deadline).toLocaleTimeString();
            button(line, "Check status", reload);
          }
          if (row.status === "failed") label.textContent += " · Ask the app for a new request.";
          if (row.status === "uncertain") button(line, "Check workspace receipt", async () => {
            await call("reconcile", {grantId, job:row.id});
            await reload();
          });
          continue;
        }
        if(kind==="project.summary"){
          if(row.result) label.textContent+=" · "+row.result;
          continue;
        }
        if(kind==="demo.record"){
          if(row.status==="running")button(line,"Check status",reload);
          if(row.status==="uncertain")button(line,"Check workspace receipt",async()=>{
            await call("reconcile",{grantId,job:row.id});
            await reload();
          });
          if(row.status==="failed")label.textContent+=" · Check the task and local recorder.";
          if(row.status==="succeeded" && receipt){
            const taskId=Number(receipt[1]);
            label.textContent=row.requestKey+" · Recording saved on VK-"+taskId;
            if(db.tasks.some(t=>t.id===taskId && !t.bin && taskLinks.visibleTask(db,t)))
              button(line,"Open task",()=>openTask(taskId));
          }
          continue;
        }
        if (receipt && row.status==="succeeded" && app.source) {
          const webhook = {
            task: Number(receipt[1]),
            read: () => call("workflowInput", { grantId, job: row.id }),
            grantId, job: row.id,
          };
          button(line,"Preview workflow",async()=>{
            const {openAutomation}=await import("./automation-editor.js");
            if(ready()) openAutomation(webhook);
          });
          if (webhookWorkflows().length)
            button(line, "Choose saved workflow", async () => {
              const { openAutomation } = await import("./automation-editor.js");
              if (!ready()) return;
              const rows = webhookWorkflows();
              show("Webhook workflows", `<div class="library-form">${rows.map(item =>
                `<button type="button" class="border" data-receipt-workflow="${esc(item.id)}">${esc(item.editions.at(-1).name)}</button>`
              ).join("")}</div>`);
              const panel = screens.at(-1).content;
              for (const control of panel.querySelectorAll("[data-receipt-workflow]")) control.onclick = () => {
                const record = db.workflows.find(item => item.id === control.dataset.receiptWorkflow && !item.archived);
                if (record?.editions.at(-1).trigger === "webhook") openAutomation(webhook, { source: "receipt", task: webhook.task, record });
              };
            });
        }
        if (row.status==="succeeded" && /^VK-/.test(row.result))
          button(line,"Manage file access",()=>shareFile(parent,grantId,row.id,reload));
        if (kind !== "work.run" && ["running","uncertain"].includes(row.status))
          button(line,"Check workspace receipt",async()=>{
            await call("reconcile",{grantId,job:row.id});
            await reload();
          });
      }
      if (next) button(controls(parent),"Older requests",()=>requests(parent,grantId,next,app));
      if (before) button(controls(parent),"Latest requests",()=>requests(parent,grantId,undefined,app));
      parent.querySelector("button")?.focus();
    }
    async function showCode(grant) {
      const {keyNote}=await import("./hosted-apps.js");
      if (!ready()) return;
      const secretName=grant.hosted?"key":"code";
      list.replaceChildren();
      message.textContent = grant.testReceipt
        ? "Connection paused. Check that the app returns the test receipt before you resume."
        : "Connection paused. Save the "+secretName+" now, then resume the connection.";
      const box = document.createElement("section");
      box.className = "stack";
      box.innerHTML = `<p>${grant.hosted?esc(keyNote(grant)):`Give the code only to ${esc(grant.caller)}. It expires at ${esc(new Date(grant.expires).toLocaleTimeString())} or when you sign out or restart the server.`}</p>
        ${grant.hosted?`<label class="field">Address<input readonly data-address value="https://${esc(grant.appsHost)}"></label><label class="field">Address for AI assistants (MCP)<input readonly data-address value="https://${esc(grant.appsHost)}/mcp"></label>`:""}
        <label class="field">Workspace ID<input readonly></label>
        <label class="field">Connection ${secretName}<input type="password" autocomplete="off" readonly></label>`;
      if (grant.testReceipt) {
        const receipt = document.createElement("p");
        receipt.textContent = "Test receipt · " + grant.testReceipt;
        box.append(receipt);
      }
      const [id,secret]=box.querySelectorAll("input:not([data-address])");
      id.value=workspace;
      secret.value=grant.code;
      list.append(box);
      const actions=controls(box);
      button(actions,"Show "+secretName,async()=>{
        secret.type=secret.type==="password"?"text":"password";
        actions.firstElementChild.textContent=(secret.type==="password"?"Show ":"Hide ")+secretName;
        message.textContent="The "+secretName+" is available here only once.";
        secret.select();
      },"");
      button(actions,"Done",()=>load());
      secret.focus();
    }
    let demoRunner=false,appsHost;
    async function configure(subscriber=false, requested) {
      const {sourceEditor}=await import("./event-source.js");
      const {hostedChoice,accessLength}=await import("./hosted-apps.js");
      if(!ready())return;
      const form=document.createElement("form");
      form.className="stack";
      form.innerHTML=`<label class="field">App name<input name="caller" required maxlength="128" autocomplete="off"></label>
        <label class="field">Project<select required name="project">${db.projects.map((name,i)=>name&&!db.archived?.includes(i)?`<option value="${i}">${esc(name)}</option>`:"").join("")}</select></label>
        <label class="field">Allow requests to<select name="action"><option value="task.create">Create tasks</option><option value="project.summary">Read task counts</option><option value="task.update">Update tasks</option><option value="quorum.request">Request a quorum review</option><option value="guide.generate">Generate a tutorial</option><option value="prd.generate">Draft product requirements</option></select></label>
        <label class="field">Fields<select name="scope"><option value="title">Title</option><option value="both">Title and description</option></select></label>
        <label class="field">Input<select name="mode"><option value="request">Task request</option><option value="event">Local webhook</option></select></label>
        <div class="stack" data-mapping></div>
        <label class="field">Request limit<input name="limit" type="number" required min="1" max="100" value="5"></label>
        <p data-access>Access lasts 15 minutes. You review each request. Only one change can run at a time. No paid calls.</p>
        <div class="wrap"><button class="primary" type="submit">Create connection</button></div>`;
      const describeAccess=()=>{
        const text=form.querySelector("[data-access]"),time=accessLength(form);
        if(!text)return;
        text.textContent=subscriber
          ? "Once enabled, the app can read these events without asking again for up to "+time+" or until it reaches the notification limit. It cannot change tasks. Share the "+(form.elements.place?.value==="hosted"?"key":"code")+" only with this app."
          : form.elements.action.value==="project.summary"
          ? "The "+time+" start when you create the connection. Once you resume, the app can read counts without asking again."
          : "Access lasts "+time+". You review each request. Only one change can run at a time. No paid calls.";
      };
      const revision=session.revision;
      const choices=(db.sops||[]).map((s,i)=>({s,i})).filter(({s})=>s.version&&!s.agent&&!procedureProblem(s,db.actions,db.removedActions)&&!s.tools?.length&&!s.allowed?.length&&s.steps?.length&&!s.steps.some(recipeStep));
      if(choices.length&&!subscriber){
        const action=form.elements.namedItem("action");
        action.add(new Option("Start a saved workflow","workflow.start"));
        const choice=document.createElement("label");
        choice.className="field";choice.textContent="Procedure";choice.hidden=true;
        const pick=document.createElement("select");pick.name="workflow";
        for(const {s,i} of choices)pick.add(new Option(s.name+" · Version "+s.version,String(i)));
        choice.append(pick);action.closest("label").after(choice);
        action.addEventListener("change",()=>choice.hidden=action.value!=="workflow.start");
      }
      const agents=session.engines.filter(name=>name==="Veritas"||name==="My harness");
      if(!subscriber && agents.length && !db.boardOnly){
        const label=document.createElement("label");
        label.className="field";
        label.textContent="Allowed task agent";
        const pick=document.createElement("select");
        pick.name="executor";
        pick.add(new Option("None",""));
        for(const agent of agents)pick.add(new Option(agent,agent));
        label.append(pick);
        const {action,mode}=form.elements;
        mode.closest("label").after(label);
        const refresh=()=>{
          pick.disabled=label.hidden=action.value!=="task.create";
          if(pick.disabled)pick.value="";
        };
        action.addEventListener("change",refresh);

        refresh();
      }
      if(!subscriber){
        const {action,scope,mode}=form.elements;
        action.add(new Option("Check a brief", "brief.review"));
        if(demoRunner)action.add(new Option("Record a demo","demo.record"));
        const hint=document.createElement("p");
        hint.hidden=true;
        const tutorialHint="The app supplies the title, audience, setup, step, expected result, failure and recovery. Review each guide before saving it in a new task’s Results.";
        action.closest("label").after(hint);
        action.addEventListener("change",()=>{
          const demo=action.value==="demo.record";
          const quorum=action.value==="quorum.request";
          const counts=action.value==="project.summary";
          describeAccess();
          const brief = action.value === "brief.review";
          const draft=brief || counts || quorum || demo || action.value==="guide.generate" || action.value==="prd.generate";
          hint.textContent=brief ? "You review each edition before sharing it with Brief checker. You start the worker separately. The app gets the names of missing fields." : counts?"Share open and completed task counts for this project. Backlog, deleted tasks, names and files stay private.":quorum?"The app proposes a question for an existing task. You must be its assigned reviewer to invite two people. The app cannot vote.":demo ? "The app chooses a sample scene, theme and task. You review each recording request. The video stays on the task." : action.value==="prd.generate"
            ? "The app supplies the requirements, an outcome and a way to check it. Review the draft before saving it in a new task’s Plan."
            : tutorialHint;
          hint.hidden=!draft;
          scope.disabled=scope.closest("label").hidden=draft;
          const direct=draft || form.elements.place?.value==="hosted";
          mode.disabled=mode.closest("label").hidden=direct;
          if(direct)mode.value="request";
        });
      }
      const source=sourceEditor(form,session.revision);
      button(form.lastElementChild,"Cancel",()=>load(),"");
      form.onsubmit=(event)=>{
        event.preventDefault();
        const {caller,project,action,scope,limit,executor}=Object.fromEntries(new FormData(form));
        const demo=action==="demo.record";
        const brief = action === "brief.review";
        const fields=brief?["task","revision","edition"]:action==="project.summary"?["revision"]:action==="quorum.request"?["task","revision","question"]:demo?["task","revision","scene","theme"]:["title","revision"];
        if(executor)fields.push("executor");
        if(action==="guide.generate") fields.push("audience","setup","step","check","failure","recovery");
        if(action==="prd.generate") fields.push(
          "audience","problem","promise","exclusions","failure","evidence","baseline","limits","deadline",
          "question","answerer","cost","impact","alternatives","recovery","data","load","dependencies",
          "compatibility","rollback","outcome","proof","verifier"
        );
        if(scope==="both") fields.push("desc");
        if(action==="task.update") fields.push("task");
        const selected=action==="workflow.start"?choices.find(c=>String(c.i)===form.elements.workflow.value):null;
        const pin=selected?{workflow:selected.i,workflowName:selected.s.name,workflowVersion:selected.s.version,revision}:{};
        run(async()=>showCode(await call("create",{...pin,policy:placed({caller,project,action,fields,executor:executor||undefined,source:source(),edition:"1",maxRequests:Number(limit),maxConcurrent:1,maxMillis:brief?300000:demo?120000:15000,maxCents:0,expires:Date.now()+900000,approval:action!=="project.summary"})})));
      };
      if(subscriber){
        const {subscribe}=await import("./subscriptions.js");
        if(!ready())return;
        for(const key of ["action","scope","mode"])form.elements.namedItem(key).closest("label").remove();
        form.querySelector("[data-mapping]").remove();
        form.querySelector("p").remove();
        form.elements.limit.parentElement.firstChild.textContent="Notification limit";
        subscribe(form,data=>run(async()=>showCode(await call("create",{...data,policy:placed(data.policy)}))));
      }
      const placed=hostedChoice(form,appsHost,describeAccess);
      describeAccess();
      if(requested){
        form.elements.caller.value=requested.name;
        if(!subscriber){
          const action=form.elements.namedItem("action");
          action.value=requested.action;
          if(!action.value)throw Error("This action is no longer available.");
          for(const option of action.options)option.disabled=!option.selected;
          action.dispatchEvent(new Event("change"));
        }
      }
      message.textContent=subscriber?"Receive notifications":appsHost===undefined?"Connect a local app":"Connect an app";
      list.replaceChildren(form);
      form.elements.caller.focus();
    }
    let filter="",urgent=false;
    async function load(before) {
      if(inbox){
        const {entries,paused,next}=await call("approvals",{project:filter||undefined,urgent,before});
        if(!ready())return;
        refresh.textContent="Refresh requests";
        message.textContent=paused?"Requests are paused.":entries.length?"Review the details before deciding.":"No matching requests.";
        list.innerHTML=`<div class="wrap"><label class="field">Project<select><option value="">All projects</option></select></label><label class="check"><input type="checkbox"><span>Due within five minutes</span></label></div>`;
        const project=list.querySelector("select"),due=list.querySelector("input");
        db.projects.forEach((name,i)=>{if(name&&!db.archived?.includes(i))project.add(new Option(name,String(i)))});
        project.value=filter;due.checked=urgent;
        project.onchange=due.onchange=event=>{
          const control=event.target===project?"select":"input";
          filter=project.value;
          urgent=due.checked;
          run(async()=>{
            await load();
            list.querySelector(control)?.focus();
          });
        };
        if(paused)return;
        for(const entry of entries){
          const row=document.createElement("section");
          row.className="stack section";
          const heading=document.createElement("h3");
          const description=document.createElement("p");
          heading.textContent=entry.caller+" · "+(db.projects[Number(entry.project)]||"Project unavailable");
          description.textContent=({"brief.review":"Check a brief","task.update":"Update task","task.create":"Create task","guide.generate":"Generate a tutorial","prd.generate":"Draft product requirements","demo.record":"Record a demo","quorum.request":"Request a quorum review","workflow.start":"Start workflow"})[entry.action]+" · Revision "+entry.revision+" · No charge · Due "+(entry.expires-Date.now()>86400000?new Date(entry.expires).toLocaleString():new Date(entry.expires).toLocaleTimeString());
          row.append(heading,description);
          button(controls(row),"Review request",()=>review(row,entry.grantId,entry.id));
          list.append(row);
        }
        if(next)button(controls(list),"Older requests",()=>load(next));
        if(before)button(controls(list),"Latest requests",()=>load());
        return;
      }
      const {entries, paused, next, demoRunner:enabled, appsHost:address} = await call("list",{before});
      if (!ready()) return;
      demoRunner=enabled===true;
      appsHost=address;
      refresh.textContent = "Refresh connections";
      list.replaceChildren();
      message.textContent = paused ? "All task requests are paused." : entries.length ? entries.some(app=>app.hosted) ? "Connected apps" : "Local connections" : "No apps connected.";
      const change = async (command, grantId) => {
        await call(command,{grantId});
        await load(before);
      };
      const add=controls(list);
      button(add,"Connect an app",()=>configure());
      button(add,"Add subscriber",()=>configure(true));
      const checklist=async(parent,app)=>{
        const {checklistConnection}=await import("./checklist-connection.js");
        if(!ready())return;
        message.textContent="";
        await checklistConnection({parent,button,controls,call,load,ready,message,app});
      };
      button(add,"Add checklist worker",()=>checklist(list));
      button(add,"Browse connections",async()=>{
        const {catalog}=await import("./connection-catalog.js");
        if(!ready())return;
        message.textContent="";
        catalog({list,button,configure,load,ready,demoRunner,check:()=>call("capabilities")});
      });
      if (entries.length || paused) button(controls(list),paused ? "Resume all requests":"Pause all requests",()=>change(paused?"resumeAll":"pauseAll"));
      for (const app of entries) {
        const {grantId,state}=app;
        const worker=app.action==="work.run";
        const item=document.createElement("section");
        item.className="stack section";
        item.style.overflowWrap="anywhere";
        const expired=app.expires<=Date.now();
        const labels = {
          scene:"Scene", theme:"Theme", edition:"Brief edition",
          audience:"Audience", setup:"Setup", step:"Step", check:"Expected result", failure:"Failure", recovery:"Recovery",
          desc: "Description", title: "Title", task: "Task number", revision: "Revision",
          executor: "Task agent · " + app.executor,
        };
        const allowed = app.fields.map(field => Object.hasOwn(labels, field) ? labels[field] : field);
        const unavailable = app.action==="demo.record" && !demoRunner;
        const libraryAction = worker && db.actions?.[app.libraryAction];
        const removedAction = worker && app.libraryAction !== undefined &&
          (!libraryAction || db.removedActions?.includes(app.libraryAction));
        const blocked = (unavailable || app.workflowBlocked || removedAction) && !expired && state !== "revoked";
        const usage = app.subscription
          ? app.subscription.history.length + " of " + app.maxRequests + " notifications"
          : app.used + " of " + app.maxRequests + " requests";
        item.innerHTML=`<h3>${esc(app.caller)} · ${esc(expired && state!=="revoked"?"expired":blocked?"blocked":state)}</h3>
          ${blocked && unavailable ? "<p>Demo recording is unavailable on this host.</p>" : blocked && removedAction ? "<p>The Library action changed or was removed. Connect its current edition. Earlier requests are still available.</p>" : blocked ? "<p>The procedure changed. Review the current version and create a new connection. Earlier requests are still available.</p>" : ""}
          <p>${esc(db.projects[Number(app.project)] || "Project unavailable")} · ${esc(usage)} · ${app.active} in progress or uncertain</p>
          ${app.hosted ? `<p>${app.keyEnded && !expired && state!=="revoked" ? "The key no longer works. Your password changed or this workspace was restored. Replace the key to reconnect the app." : appsHost ? "Hosted app · https://"+esc(appsHost) : "Hosted app · Its address is off, so the app can't connect."}</p>` : ""}
          <small>Expires ${esc(new Date(app.expires).toLocaleString())} · No paid calls</small>
          <small>${app.action==="review.read"?"Read-only review":worker?(libraryAction?esc(libraryAction.name):"Find open items"):app.subscription?esc(app.subscription.events.join(", ")):app.workflow?esc(app.workflow.name)+" · Version "+app.workflow.version:app.action==="brief.review"?"Check a brief":app.action==="project.summary"?"Read task counts without further approval":app.action==="demo.record"?"Record a demo":app.action==="quorum.request"?"Request a quorum review":app.action==="prd.generate"?"Draft product requirements":app.action==="guide.generate"?"Generate a tutorial":app.action==="task.update"?"Update tasks":"Create tasks"} · ${esc(allowed.join(", ") || "No optional fields")}</small>
          ${worker || app.subscription ? "" : "<small>App access only · No verified individual sender</small>"}`;
        if(app.source){
          const source=document.createElement("p");
          source.textContent=[app.source.type,...Object.entries(app.source.map).map(([to,from])=>from+" → "+to)].join(" · ");
          item.append(source);
        }
        const actions=controls(item);
        const detail=document.createElement("div");
        detail.className="stack";
        if (app.subscription && !app.hosted && state === "active" && !expired && !paused) {
          if (app.confirmed) {
            const status = document.createElement("small");
            status.textContent = "Receiving app verified";
            item.append(status);
          } else {
            const verify = controls(item);
            verify.innerHTML = '<label class="field">Verification number from the receiving app<input autocomplete="off" spellcheck="false" maxlength="10"></label>';
            const field = verify.querySelector("input");
            button(verify,"Verify subscriber", async () => {
              await call("confirmSubscriber", {grantId, pairing: field.value.trim().toLowerCase()});
              await load(before);
            });
          }
        }
        if(app.subscription)button(actions,"Delivery history",async()=>{
          const {history}=await import("./subscriptions.js");
          if(!ready())return;
          history(detail,app,button,async row=>{
            await call("resend",{grantId,seq:row.seq,attempt:row.attempts});
            await load(before);
          });
          message.textContent="Delivery history for "+app.caller;
        });
        else button(actions,"View requests",()=>requests(detail,grantId,undefined,app));
        if(worker && !paused && !expired && !blocked && state==="active" && app.used<app.maxRequests && !app.active)
          button(actions,"Check a list",()=>checklist(detail,app));
        if(state!=="revoked" && !expired) {
          if(!paused && !blocked) button(actions,state==="paused"?"Resume connection":"Pause connection",()=>change(state==="paused"?"resume":"pause",grantId));
          if(!worker && app.action!=="review.read" && !blocked)button(actions,app.hosted?"Replace key":"Replace code",async()=>{
            message.textContent=app.hosted?"Replacing the key pauses requests and invalidates the previous key.":"Replacing the code pauses requests and invalidates the previous code.";
            detail.replaceChildren();
            const row=controls(detail);
            button(row,"Pause and replace",async()=>showCode(await call("rotate",{grantId})));
            button(row,"Cancel",()=>load(before),"");
          },"");
          if(app.hosted && appsHost)button(actions,"Download connector",async()=>{
            const {saveConnector}=await import("./hosted-apps.js");
            saveConnector(await call("connector",{grantId}),app.caller);
            message.textContent="Import this file into the service, then enter the connection key there. The file doesn't contain the key.";
          },"");
          button(actions,"Revoke access",()=>change("revoke",grantId),"");
        }
        item.append(detail);
        list.append(item);
      }
      if(next)button(controls(list),"Older connections",()=>load(next));
      list.querySelector("button")?.focus();
    }
    refresh.onclick = () => {this.dataset.open="";run(()=>load());};
  }
});
