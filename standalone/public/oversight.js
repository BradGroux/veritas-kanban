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
          '<p class="muted">Turning off approvals releases waiting requests. Instructions and copied skills go to the selected provider with future requests.</p>' +
          session.engines
            .map(
              (name, i) =>
                "<details><summary>" +
                esc(name) +
                ' profile</summary><label class="field">Capabilities, instructions and limits<textarea maxlength="16000" rows="6" name="profile' +
                i +
                '">' +
                esc(profiles[name]) +
                "</textarea></label>" +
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
              input.value + "\n" + skillFile(skills[+b.dataset.copy]);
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
