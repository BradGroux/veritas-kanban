function goalPanel(t, manage) {
  const all = [...goalModel.projectGoals(db.goalEvents).values()];
  const linked = all.filter((g) => g.tasks.has(t.id));
  if (!manage && !linked.length && !t.gate?.proof && !t.gate?.approval)
    return "";
  const editable = !cannotEditBoard() && taskLinks.visibleTask(db, t);
  const add =
    editable && manage ? btn("goal:create", "Add goal", "Plus", "blue") : "";
  const link =
    editable && manage && all.length > linked.length
      ? btn("goal:join", "Link existing goal", "", "border")
      : "";
  const rows = linked
    .map((goal) => {
      const checks = [...goal.checks.values()];
      const open = checks.filter(
        (c) =>
          !["Passed", "Excepted"].includes(
            gates.evidenceState(t, goal, c, db.accounts),
          ),
      ).length;
      const action = (kind, label, c, cls = "blue") =>
        editable
          ? btn(
              "goal:" + kind + ":" + goal.id + (c ? ":" + c.id : ""),
              label,
              "",
              cls,
            )
          : "";
      const names = [...goal.tasks].map((key) => {
        const item = db.tasks.find((x) => x.id === key);
        if (!taskLinks.visibleTask(db, item))
          return "<small>Archived task</small>";
        return key === t.id
          ? "<small>VK-" + key + " · This task</small>"
          : btn(
              "open:" + key,
              "VK-" + key + " · " + esc(item.title),
              "",
              "blue",
            );
      });
      const controls = manage
        ? action("revise", "Edit goal") +
          action("add", "Add check") +
          (db.tasks.some(
            (x) => !goal.tasks.has(x.id) && taskLinks.visibleTask(db, x),
          )
            ? action("attach", "Link task")
            : "") +
          (goal.tasks.size > 1 && (!t.gate?.proof || manageRules(t))
            ? action("detach", "Unlink this task")
            : "")
        : btn("section:Goals", editable ? "Manage" : "View goal", "", "blue");
      return `<div class="goal-item stack"><div><h3>${esc(goal.title)}</h3><small>Revision ${goal.revision} · ${checks.length ? open + " of " + checks.length + " open" : "No checks yet"}</small></div>
 ${checks
   .map((c, i) => {
     const localResults = c.results.filter((r) => r.task === t.id);
     const state = gates.evidenceState(t, goal, c, db.accounts);
     const permission = gates.permissionFor(t, goal, c, db.accounts);
     const exception = permission?.grant;
     const options =
       manage &&
       manageRules(t) &&
       t.gate?.proof &&
       c.method === "Human review" &&
       goalModel.productVersion(t) &&
       state !== "Passed"
         ? permission
           ? (exception ? "" : action("waive", "Grant exception", c)) +
             action(
               "revoke",
               exception ? "Revoke exception" : "Require check",
               c,
             )
           : db.accounts[me].role === "owner"
             ? action("allow", "Allow an exception", c)
             : ""
         : "";
     return `<div class="goal-check" tabindex="-1" data-goal-check="${esc(c.id)}"><div class="wrap"><div class="grow"><small>Check ${i + 1} · ${esc(c.method)} · v${c.edition}</small><p>${esc(c.title)}</p></div><strong class="${["Failed", "Needs recheck"].includes(state) ? "danger" : ""}">${state}</strong></div>
 <div class="wrap">${action("record", "Record result", c)}${manage ? action("edit", "Edit check", c) : ""}${options}</div>
 ${exception ? exceptionNote(exception) : ""}
 ${
   localResults.length
     ? `<details><summary>Evidence (${localResults.length})</summary>${localResults
         .slice()
         .reverse()
         .map((result) => {
           const author = db.accounts.find((a) => a.id === result.actor);
           return `<div class="note"><strong>${result.outcome} · ${esc(result.method)}</strong> ${attemptLink(t, result)}<p>${esc(result.note)}</p><small>VK-${result.task}${result.product ? " · Work product v" + result.product : ""} · ${esc(author?.name || "Former member")} · ${esc(new Date(result.at).toLocaleString())}</small><p>Goal r${result.revision} · ${esc(result.objective)}</p><p>Check v${result.edition} · ${esc(result.title)}</p></div>`;
         })
         .join("")}</details>`
     : ""
 }</div>`;
   })
   .join("")}
 ${manage ? `<div class="wrap">${names.join("")}</div>` : ""}
 ${
   manage
     ? `<details><summary>Goal history</summary>${goal.history
         .filter((row) => row.kind !== "record")
         .reverse()
         .map((row) => {
           const action = {
             allow: "Allowed an exception",
             revoke: "Withdrew permission",
             waive: "Granted an exception",
             create: "Added goal",
             revise: "Changed goal",
             attach: "Linked task",
             detach: "Unlinked task",
             add: "Added check",
             edit: "Changed check",
           }[row.kind];
           const actor = db.accounts.find((a) => a.id === row.actor);
           return `<div class="note"><small>${esc(actor?.name || "Former member")} · ${esc(new Date(row.at).toLocaleString())}</small><p>${action} · VK-${row.task}${row.check && ["allow", "revoke", "waive"].includes(row.kind) ? " · " + esc(goal.checks.get(row.check).title) : ""}${row.note ? " · " + esc(row.note) + " · Until " + esc(new Date(row.expires).toLocaleString()) : ""}${row.title ? " · " + esc(row.title) : ""}${row.method ? " · " + esc(row.method) : ""}</p></div>`;
         })
         .join("")}</details>`
     : ""
 }
 <div class="wrap">${controls}</div>
 </div>`;
    })
    .join("");
  return `<section class="task-goals stack"><div class="wrap"><h2 class="grow">Goals</h2>${manage && manageRules(t) ? btn("goal:rules", "Task rules", "", "border") : ""}${link}${add}</div>${ruleStatus(t)}${rows || '<p class="muted">Describe the result you want. Add checks when you know how to verify it.</p>'}</section>`;
}
function goalEditor(t, kind, key, checkId, run) {
  if (!taskLinks.visibleTask(db, t) || cannotEditBoard()) return;
  if (kind === "rules") return editRules(t);
  const all = goalModel.projectGoals(db.goalEvents);
  const g = all.get(key),
    c = g?.checks.get(checkId);
  const text = (label, value = "") =>
    field(
      label,
      `<textarea name="title" required maxlength="1000" rows="3">${esc(value)}</textarea>`,
    );
  const method = field(
    "How to verify",
    `<select name="method">${goalModel.methods.map((m) => `<option ${m === c?.method ? "selected" : ""}>${m}</option>`).join("")}</select>`,
  );
  const picker = (label, items) =>
    field(
      label,
      `<select name="target" required><option value="">Choose…</option>${items.map(([id, title]) => `<option value="${id}">${esc(title)}</option>`).join("")}</select>`,
    );
  let title, body;
  switch (kind) {
    case "allow":
    case "waive":
    case "revoke":
      if (!manageRules(t)) return;
      title = {
        allow: "Allow an exception",
        waive: "Grant exception",
        revoke: "Withdraw permission",
      }[kind];
      body = `<p>VK-${t.id} · ${esc(c.title)} · Work product v${goalModel.productVersion(t)}</p><p>${kind === "allow" ? "An owner or admin may grant one temporary exception to this check. It stays required until then." : kind === "revoke" ? "This check will require a passing result again." : "Work can advance without this result until expiry. All other checks and approval rules still apply."}</p>`;
      if (kind === "waive")
        body +=
          field(
            "Reason",
            '<textarea required name="note" maxlength="1000"></textarea>',
          ) +
          field(
            "Expires in",
            '<select name="hours" required><option value="">Choose…</option><option value="1">1 hour</option><option value="4">4 hours</option><option value="24">24 hours</option></select>',
          );
      break;
    case "create":
      title = "Add goal";
      body = text("Desired result");
      break;
    case "revise":
      title = "Edit goal";
      body =
        text("Desired result", g.title) +
        "<p>All linked tasks will use this revision. Earlier results will need a recheck.</p>";
      break;
    case "add":
      title = "Add check";
      body = text("What must be true?") + method;
      break;
    case "edit":
      title = "Edit check";
      body =
        text("What must be true?", c.title) +
        method +
        "<p>Earlier evidence stays available. Only this check will need a recheck.</p>";
      break;
    case "join":
      title = "Link existing goal";
      body = picker(
        "Goal",
        [...all.values()]
          .filter((x) => !x.tasks.has(t.id))
          .map((x) => [x.id, x.title]),
      );
      break;
    case "attach":
      title = "Link task";
      body = picker(
        "Task",
        db.tasks
          .filter((x) => !g.tasks.has(x.id) && taskLinks.visibleTask(db, x))
          .map((x) => [x.id, "VK-" + x.id + " · " + x.title]),
      );
      break;
    case "detach":
      title = "Unlink this task";
      body =
        "<p>Remove this goal from VK-" +
        t.id +
        "? Prior results stay in this task’s Results tab.</p>";
      break;
    case "record":
      title = "Record result";
      body = `${run ? "<p>Session " + esc(run.slice(0, 10)) + " · Your note and result will be shared. The reply stays private.</p>" : ""}<p>${esc(c.title)} · v${c.edition}</p>
 ${field("Result", '<select name="outcome" required><option value="">Choose…</option><option>Passed</option><option>Failed</option><option>Cancelled</option></select>')}
 ${field(c.method === "Test" ? "Test command and observed result" : "Evidence from " + c.method.toLowerCase(), '<textarea name="note" required maxlength="4000" rows="4"></textarea>')}
 <details class="stack"><summary>Supporting files and links</summary>
 ${t.sources?.length ? field("File from this task", `<select name="source"><option value="">None</option>${t.sources.map((f, i) => `<option value="${i}">${esc(f.name)}</option>`).join("")}</select>`) : "<small>Attach a document or screenshot in Results first.</small>"}
 ${goalModel.referenceKinds.map((label, i) => field(label + " link", `<input name="ref${i}" type="url" maxlength="2048" placeholder="https://">`)).join("")}
 </details>
 <p class="muted">${goalModel.productVersion(t) ? "Work product v" + goalModel.productVersion(t) + " · " : ""}This result applies to this task only. No automated work will start.</p>`;
      break;
    default:
      return;
  }
  let form;
  if (["create", "add", "edit", "join", "attach"].includes(kind)) {
    const trigger = ["goal", kind, key, checkId].filter(Boolean).join(":");
    form = taskEditor("goal", title, body, "Save", trigger);
    if (!form) return;
  } else {
    show(
      title,
      (g ? `<p class="muted">${esc(g.title)} · Revision ${g.revision}</p>` : "") + body,
      "goal",
      kind === "detach" ? "Unlink" : "Save",
    );
    form = screens.at(-1).content.querySelector("form");
  }
  form.goalRoute = [kind, key, checkId, run];
  form.goalEvent = {
    id: crypto.randomUUID(),
    kind: kind === "join" ? "attach" : kind,
    task: t.id,
    ...(g ? { goal: key } : {}),
    ...(c ? { check: checkId } : {}),
    ...(kind === "allow" ? { scope: gates.checkScope(t) } : {}),
    ...(["waive", "revoke"].includes(kind)
      ? { permission: gates.permissionFor(t, g, c, db.accounts)?.id }
      : {}),
    ...(kind === "record" || kind === "allow"
      ? {
          ...(run ? { run } : {}),
          revision: g.revision,
          edition: c.edition,
          product: goalModel.productVersion(t),
        }
      : {}),
  };
  form.goalCount = db.goalEvents?.length ?? 0;
}
function saveGoal(form, data, t) {
  if (!form.isConnected || cannotEditBoard() || form.goalEvent.task !== t.id)
    return;
  const events = db.goalEvents || [];
  if (events.length !== form.goalCount)
    return toast("This goal changed. Reopen it before editing.");
  const row = { ...form.goalEvent, actor: db.accounts[me].id, at: Date.now() };
  if (row.kind === "waive") {
    row.expires = row.at + Number(data.hours) * 3600000;
    row.role = db.accounts[me].role;
  }
  if (data.target) {
    if (row.goal) row.task = Number(data.target);
    else row.goal = data.target;
  }
  for (const key of ["title", "method", "outcome", "note"])
    if (key in data) row[key] = data[key].trim();
  if (row.kind === "record") {
    if (data.source) row.source = Number(data.source);
    for (const [i, label] of goalModel.referenceKinds.entries()) {
      const url = data["ref" + i]?.trim();
      if (!url) continue;
      if (!goalModel.validReference(url))
        return toast("Use an HTTP or HTTPS link without credentials.");
      (row.references ??= {})[label] = url;
    }
  }
  const board = { ...db, goalEvents: [...events, row] };
  const error =
    goalModel.goalError(db, board, row.actor) ||
    gates.exceptionError(db, board, db.accounts, db.accounts[me]);
  if (error) return toast(error);
  db.goalEvents = board.goalEvents;
  save();
  if (form.closest(".task-editor")) return render();
  returnFromScreen();
}
function manageRules(t) {
  return (
    t.s !== 3 &&
    taskLinks.visibleTask(db, t) &&
    ["owner", "admin"].includes(db.accounts[me].role)
  );
}
function editRules(t) {
  if (!manageRules(t)) return;
  const current = t.gate || { proof: 0, approval: false };
  show(
    "Task rules",
    `<p>These rules apply to VK-${t.id}. Moving past a required stage also checks its rules.</p>
 ${field("Require evidence", `<select name="proof">${gates.proofStages.map((name, i) => `<option value="${i}" ${current.proof === i ? "selected" : ""}>${name}</option>`).join("")}</select>`)}
 <p class="muted">Each check needs a passing result on the current work product. The owner can allow a temporary exception for an individual human review check. Independent approval still applies.</p>
 ${
   session.personal
     ? ""
     : `
 ${field("Completion", `<select name="approval"><option value="no">Follow task assignments</option><option value="yes" ${current.approval ? "selected" : ""}>Require independent approval</option></select>`)}
 <p class="muted">Independent approval requires a human reviewer other than the task owner. An assigned reviewer always has to decide.</p>`
 }`,
    "rules",
  );
  screens.at(-1).content.querySelector("form").dataset.task = t.id;
}
function saveRules(f, data, t) {
  if (!f.isConnected || !manageRules(t) || +f.dataset.task !== t.id) return;
  t.gate = { proof: +data.proof, approval: data.approval === "yes" };
  log(
    t,
    "Task rules · " +
      gates.proofStages[t.gate.proof] +
      (t.gate.approval ? " · Independent approval" : " · Follow assignments"),
  );
  save();
  returnFromScreen();
}
function ruleStatus(t) {
  const rule = t.gate;
  if (!rule?.proof && !rule?.approval) return "";
  const proof = rule.proof
    ? gates.proofIssue(db, t, db.accounts) ||
      "Evidence rules satisfied for work product v" +
        goalModel.productVersion(t) +
        "."
    : "";
  const human = rule.approval
    ? gates.approvalIssue(t, db.accounts) ||
      (t.s === 3 && t.decision === "Approved"
        ? "Approved by "
        : "Approval required from ") +
        db.people[t.reviewer] +
        "."
    : "";
  return `<div class="note"><b>Task rules · ${gates.proofStages[rule.proof]}</b>${proof ? "<p>" + esc(proof) + "</p>" : ""}${human ? "<p>" + esc(human) + "</p>" : ""}</div>`;
}

function attemptLink(t, r) {
  if (!taskLinks.visibleTask(db, t)) return "Attempt unavailable";
  return `<a class="trace-link" href="#task/${t.id}?tab=results&attempt=${esc(r.id)}">Attempt ${r.attempt}</a>`;
}
function reviewLinks(t) {
  const reviews = new Map();
  t.events.forEach((event, index) => {
    if (
      event[3] !== "decision" ||
      !event[5]?.goalCount ||
      event[5].goalCount > db.goalEvents?.length
    )
      return;
    const goals = goalModel.projectGoals(
      (db.goalEvents || []).slice(0, event[5].goalCount),
    );
    for (const g of goals.values()) {
      if (!g.tasks.has(t.id)) continue;
      for (const check of g.checks.values()) {
        const r = check.results.findLast((x) => x.task === t.id);
        if (!r || check.edition !== r.edition || g.revision !== r.revision)
          continue;
        if (!reviews.has(r.id)) reviews.set(r.id, []);
        reviews
          .get(r.id)
          .push(
            `<a class="trace-link" href="#task/${t.id}?tab=results&decision=${index + 1}&proof=1">${esc(event[1].split(" · ")[0])} · ${esc(event[2])}</a>`,
          );
      }
    }
  });
  return reviews;
}
function supportingEvidence(t, r, reviews) {
  if (!taskLinks.visibleTask(db, t)) return "";
  const file = t.sources?.[r.source];
  const links = Object.entries(r.references || {}).filter(([, url]) =>
    goalModel.validReference(url),
  );
  const decisions = reviews.get(r.id) || [];
  return `<div class="wrap">
  ${r.source == null ? "" : file ? btn("source:" + r.source, esc(file.name), "Paperclip", "border") : "File unavailable"}
  ${links.map(([label, url]) => `<a class="trace-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} · ${esc(new URL(url).hostname)}</a>`).join("")}
  ${decisions.join("")}</div>`;
}
function checkSummary(t) {
  const exceptions = [];
  const missing = [...goalModel.projectGoals(db.goalEvents).values()]
    .filter((g) => g.tasks.has(t.id))
    .flatMap((g) =>
      [...g.checks.values()].filter((c) => {
        const grant = gates.permissionFor(t, g, c, db.accounts)?.grant;
        if (grant)
          exceptions.push(
            "<strong>" + esc(c.title) + "</strong>" + exceptionNote(grant),
          );
        return !grant && !c.results.some((r) => r.task === t.id);
      }),
    );
  return { exceptions, missing };
}
function reviewExceptions(t) {
  const { exceptions } = checkSummary(t);
  return exceptions.length
    ? '<section class="stack"><h2>Active exceptions</h2>' + exceptions.join("") + "</section>"
    : "";
}
function verificationPanel(t) {
  if (!taskLinks.visibleTask(db, t))
    return "<p>Restore this task to view verification history.</p>";
  const trail = goalModel.evidenceTrail(db, t.id);
  const reviews = reviewLinks(t);
  const pending = (t.requirements || []).filter((r) => !r.version);
  const { exceptions, missing } = checkSummary(t);
  if (
    !exceptions.length &&
    !trail.length &&
    !missing.length &&
    !pending.length &&
    !t.commits?.length &&
    t.s !== 2
  )
    return "";
  return `<section class="verification stack"><h2>Verification history</h2>
    ${exceptions.join("")}
    ${retryAdvice(t, trail)}
    ${cannotEditBoard() ? "<small>Only editors can record checks.</small>" : ""}
    ${t.s === 2 ? "<p>Pending approval · " + esc(db.people[t.reviewer] || "Unassigned") + "</p>" : ""}
    ${pending.map((r) => `<p>Pending delivery · ${esc(r.title)}</p>`).join("")}
    ${missing.map((c) => `<p>Missing result · <a class="trace-link" href="#task/${t.id}?tab=goals&check=${esc(c.id)}">${esc(c.title)}</a></p>`).join("")}
    ${trail
      .map(
        ({ result: r, author, artifact, status, reason }) =>
          `<div class="note" tabindex="-1" data-result="${esc(r.id)}"><div class="wrap"><strong>${esc(r.title)}</strong><span>${esc(status)}${status === r.outcome ? "" : " · " + esc(r.outcome)}</span></div>
       <small>Attempt ${r.attempt} · ${r.run ? "Session " + esc(r.run.slice(0, 10)) + " · " : ""}${esc(r.method)} recorded by ${esc(author)} · ${esc(new Date(r.at).toLocaleString())}</small>
       <p>${esc(r.note)}</p>${reason ? `<p>${esc(reason)}</p>` : ""}<small>${esc(r.objective)} · Goal r${r.revision} · Check v${r.edition}</small>
       ${status !== "Detached" ? `<a class="trace-link" href="#task/${t.id}?tab=goals&check=${esc(r.check)}">View goal and check</a>` : ""}
       ${supportingEvidence(t, r, reviews)}
       ${!r.product ? "" : artifact ? `<details><summary>View work product v${r.product}</summary><p>${esc(artifact)}</p></details>` : "<p>Work product unavailable</p>"}</div>`,
      )
      .join("")}
    ${t.commits?.length ? `<details><summary>Developer details</summary>${gitPanel(t)}</details>` : ""}
  </section>`;
}

function checkHistory(t) {
  const trail = goalModel.evidenceTrail(db, t.id);
  if (!trail.length) return "";
  return `<section class="stack"><h2>Check history</h2>${trail
    .map(
      ({
        result: r,
        author,
      }) => `<div class="note" tabindex="-1" data-result="${esc(r.id)}">
    <strong>${esc(r.title)} · ${esc(r.outcome)}</strong>
    <small>${esc(r.objective)} · ${esc(author)} · ${esc(new Date(r.at).toLocaleString())}</small>
    <p>${esc(r.note)}</p>${attemptLink(t, r)}</div>`,
    )
    .join("")}</section>`;
}

function retryAdvice(t, trail) {
  return goalModel
    .repeatedFailures(trail, db.accounts)
    .map(
      (rows) => `<div class="note retry-advice">
 <strong>${esc(rows[0].title)} failed on ${rows.length} attempts</strong>
 <p>Compare the failure notes in History. Fix the cause, then run this check again.</p>
 <div class="wrap">${rows.map((r) => `<a class="trace-link" href="#task/${t.id}?tab=history&attempt=${esc(r.id)}">Attempt ${r.attempt}</a>`).join("")}</div></div>`,
    )
    .join("");
}

function exceptionNote(grant) {
  const by = db.accounts.find((a) => a.id === grant.actor);
  return `<p>Exception until ${esc(new Date(grant.expires).toLocaleString())} · ${esc(by.name)} · ${esc(grant.note)}</p><small>Work may advance without this result. Approval rules still apply.</small>`;
}
