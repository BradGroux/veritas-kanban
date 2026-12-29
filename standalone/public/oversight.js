// Profile instructions are plain text. Only replace a complete, unchanged copy.
function profileProcedure(s, index) {
  return [
    "SOP " + (index + 1) + " · Version " + sopVersion(s) + " · " + s.name,
    ...Object.keys(fieldNames).filter(k => k !== "tools" && k !== "change")
      .flatMap(k => {
        const text = k === "text" ? s.steps.join("\n") : s[k];
        return text ? [(s.agent && agentNames[k] || fieldNames[k]) + "\n" + text] : [];
      }),
    "End of SOP " + (index + 1),
  ].join("\n").replace(/\r\n?/g, "\n");
}

function profileProcedurePicker() {
  const options = procedures().map((s, index) =>
    procedureProblem(s, toolsCatalog(), db.removedActions) ? "" :
      '<option value="' + index + '">' + esc(s.name) + " · Version " + sopVersion(s) + "</option>"
  ).join("");
  return options ? '<div class="stack"><label class="field">Copy SOP instructions<select data-procedure>' +
    '<option value="">Choose an SOP</option>' + options + '</select></label>' +
    '<div data-comparison hidden></div></div>' : "";
}

function reviewProfileProcedure(select) {
  const section = select.closest("details");
  const input = section.querySelector("textarea");
  const review = section.querySelector("[data-comparison]");
  review.replaceChildren();
  review.hidden = !select.value;
  if (review.hidden) return;
  const index = Number(select.value);
  const current = procedures()[index];
  const problem = procedureProblem(current, toolsCatalog(), db.removedActions);
  if (problem) { review.textContent = problem; return; }
  select.selectedOptions[0].textContent = current.name + " · Version " + sopVersion(current);
  const original = input.value;
  const prefix = "SOP " + (index + 1) + " · Version ";
  const offset = original.indexOf(prefix);
  const copy = profileProcedure(current, index);
  let previous;
  let proposed;
  if (offset < 0) {
    proposed = [original, copy].filter(Boolean).join("\n");
  } else {
    const match = [current, ...(current.history || [])].find(s => {
      const text = profileProcedure(s, index);
      const end = offset + text.length;
      return (offset === 0 || original[offset - 1] === "\n") &&
        original.startsWith(text, offset) && (end === original.length || original[end] === "\n");
    });
    if (!match || offset !== original.lastIndexOf(prefix)) {
      review.textContent = "This profile contains edited or multiple copies. Check the instructions before replacing them.";
      return;
    }
    if (match === current) { review.textContent = "This profile already has this version."; return; }
    previous = profileProcedure(match, index);
    proposed = original.slice(0, offset) + copy + original.slice(offset + previous.length);
  }
  if (proposed.length > input.maxLength) {
    review.textContent = "Shorten the profile before adding this SOP.";
    return;
  }
  review.innerHTML = '<div class="stack"><p>Saving sends these instructions with future requests to this provider. Action permissions stay unchanged.</p>' +
    (previous ? '<b>Current copy</b><p class="field-value">' + esc(previous) + '</p>' : '') +
    '<b>Proposed copy</b><p class="field-value">' + esc(copy) + '</p>' +
    '<div><button type="button" class="border">' + (previous ? "Replace copy" : "Add instructions") + '</button></div></div>';
  review.querySelector("button").onclick = () => {
    const latest = procedures()[index];
    if (original !== input.value || procedureProblem(latest, toolsCatalog(), db.removedActions) ||
        profileProcedure(latest, index) !== copy) {
      review.textContent = "The instructions changed. Select the SOP again to compare.";
      return;
    }
    input.value = proposed;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    select.value = "";
    review.replaceChildren();
    review.hidden = true;
    input.focus();
  };
}

customElements.define(
  "vk-oversight",
  class extends HTMLElement {
    connectedCallback() {
      this.className = "stack";
      this.run("read");
    }
    async run(action, extra = {}) {
      if (this.busy) return;
      this.busy = true;
      try {
        const data = await api("agent/controls", { action, ...extra });
        if (!this.isConnected) return;
        const {
          paused,
          approve,
          limit,
          hard,
          profiles,
          revision,
          used,
          waiting,
          history,
        } = data;
        const control = (action, label, row) =>
          '<button type="button" class="border" data-control="' +
          action +
          '" data-attempt="' +
          (row?.attempt ?? "") +
          '">' +
          label +
          "</button>";
        const skills = resourcesOf("Skill");
        const picker = profileProcedurePicker();
        this.innerHTML =
          '<div class="bar"><h2>Agent oversight</h2><div class="wrap">' +
          control("read", "Refresh") +
          control(
            paused ? "resume" : "pause",
            paused ? "Resume agents" : "Pause all agents",
          ) +
          "</div></div>" +
          '<p class="muted">' +
          (paused
            ? "Paused. Running attempts were canceled. Queued work waits for resume."
            : "Pausing cancels running attempts and holds queued work.") +
          "</p>" +
          '<p class="' +
          (limit && used >= 0.8 * limit ? "danger" : "muted") +
          '">' +
          used +
          (limit ? " of " + limit : "") +
          " runs this month (UTC)" +
          (limit && used >= 0.8 * limit
            ? " · " + (used >= limit ? "Budget reached" : "Approaching budget")
            : "") +
          "</p>" +
          (waiting.length
            ? "<h2>Queue · This browser session</h2>" +
              waiting
                .map(
                  (r) =>
                    "<details><summary>" +
                    esc(r.engine) +
                    (r.task ? " · VK-" + r.task : "") +
                    " · " +
                    (approve && !r.approved ? "Needs approval" : "Queued") +
                    '</summary><p class="field-value">' +
                    esc(r.preview) +
                    '</p><div class="wrap">' +
                    (approve && !r.approved
                      ? control("approve", "Approve run", r)
                      : "") +
                    control("reject", "Cancel run", r) +
                    "</div></details>",
                )
                .join("")
            : "") +
          '<form class="stack"><label class="field">Monthly run budget (0 for unlimited)<input type="number" name="limit" min="0" max="1000000" required value="' +
          limit +
          '"></label>' +
          '<label class="check"><input type="checkbox" name="hard" ' +
          (hard ? "checked" : "") +
          ">Stop at the budget</label>" +
          '<label class="check"><input type="checkbox" name="approve" ' +
          (approve ? "checked" : "") +
          ">Require approval before dispatch</label>" +
          '<p class="muted">Turning off approvals releases waiting requests. Future requests include the instructions you save here. Adding a skill copies its instructions only.</p>' +
          session.engines
            .map(
              (name, i) =>
                "<details><summary>" +
                esc(name) +
                ' profile</summary><label class="field">Capabilities, instructions and limits<textarea maxlength="16000" rows="6" name="profile' +
                i +
                '">' +
                esc(profiles[name]) +
                "</textarea></label>" + picker +
                skills
                  .map(
                    (s, j) =>
                      '<button type="button" data-copy="' +
                      j +
                      '">Add ' +
                      esc(s.name) +
                      " · v" +
                      ((s.versions?.length ?? 0) + 1) +
                      "</button>",
                  )
                  .join("") +
                "</details>",
            )
            .join("") +
          '<div><button class="primary">Save agent settings</button></div></form>' +
          "<details><summary>Execution history · Latest 50 runs</summary>" +
          history
            .map(
              (r) =>
                "<p>" +
                esc(r.engine) +
                (r.task ? " · VK-" + r.task : "") +
                " · " +
                esc(r.status) +
                " · " +
                esc(new Date(r.started).toLocaleString()) +
                (r.ended
                  ? " · " + Math.round((r.ended - r.started) / 1000) + "s"
                  : "") +
                "</p>",
            )
            .join("") +
          "</details>";
        this.onchange = (event) => {
          if (event.target.matches("[data-procedure]")) reviewProfileProcedure(event.target);
        };
        this.onclick = (e) => {
          const b = e.target.closest("button");
          if (!b) return;
          if (b.dataset.control)
            this.run(b.dataset.control, {
              revision,
              attempt: b.dataset.attempt,
            });
          if (b.dataset.copy) {
            const input = b.closest("details").querySelector("textarea");
            const text =
              input.value + "\n" + skills[+b.dataset.copy].body;
            if (text.length > 16000) return toast("Profile is too long.");
            input.value = text;
            input.focus();
          }
        };
        this.querySelector("form").onsubmit = (e) => {
          e.preventDefault();
          e.stopPropagation();
          const fields = new FormData(e.target);
          this.run("configure", {
            revision,
            limit: Number(fields.get("limit")),
            hard: fields.has("hard"),
            approve: fields.has("approve"),
            profiles: Object.fromEntries(
              session.engines.map((name, i) => [
                name,
                fields.get("profile" + i),
              ]),
            ),
          });
        };
        if (action === "configure") toast("Agent settings saved");
      } catch (e) {
        if (!this.innerHTML) this.textContent = e.message;
        else toast(e.message);
      } finally {
        this.busy = false;
      }
    }
  },
);
