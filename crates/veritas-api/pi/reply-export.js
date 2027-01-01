// Only native, server-confirmed Pi replies can request a separate export.
const piReplyFilename = "VERITAS-review.txt";

function piReplyExportAvailable(chat, message) {
  if (browserBoard || !session.local || !session.piReviewExport || db.boardOnly ||
      db.accounts[me]?.role !== "owner" || archivedChats || !Number.isSafeInteger(chat?.task) ||
      chat.archived || message?.role !== "assistant" || !message.attemptId) return false;
  const task = db.tasks.find(row => row.id === chat.task);
  return taskLinks.visibleTask(db, task) && !task.bin && session.piReviewExports?.some(entry =>
    entry.task === chat.task && entry.threadId === chat.id && entry.attemptId === message.attemptId);
}

function rememberPiReplyExport(chat, result) {
  if (!session.piReviewExport || result.piReviewExport !== true || result.agent !== "Pi" ||
      !Number.isSafeInteger(chat.task) || !result.attemptId) return;
  const entries = (session.piReviewExports || []).filter(entry => entry.attemptId !== result.attemptId);
  session.piReviewExports = [...entries.slice(-63), {
    task: chat.task, threadId: chat.id, attemptId: result.attemptId,
  }];
}

function refreshPiReplyExports(state) {
  session.piReviewExport = state.piReviewExport === true && state.accounts[state.slot]?.role === "owner";
  session.piReviewExports = session.piReviewExport ? state.piReviewExports : [];
  if (chatOpen && !roomOpen && !squadOpen) bindPiReplyExports(dock, selectedChat());
}

function bindPiReplyExports(panel, chat) {
  panel.querySelectorAll(".chat-log > article.turn").forEach((article, index) => {
    const message = chat?.messages[index];
    const existing = article.querySelector("[data-pi-reply-export]");
    if (!piReplyExportAvailable(chat, message)) {
      if (existing === document.activeElement) article.focus();
      existing?.remove();
      return;
    }
    if (existing) return;
    article.tabIndex = -1;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "border";
    button.dataset.piReplyExport = "";
    button.textContent = "Review Pi reply export";
    button.onclick = () => reviewPiReplyExport(chat, message, article, button);
    article.append(button);
  });
}

async function reviewPiReplyExport(chat, message, article, button) {
  if (!piReplyExportAvailable(chat, message) || document.querySelector("dialog[data-pi-export]")) return;
  const workspace = session.workspace;
  const actor = db.accounts[me].id;
  const target = { task: chat.task, threadId: chat.id, attemptId: message.attemptId };
  const dialog = document.createElement("dialog");
  dialog.dataset.piExport = "";
  dialog.setAttribute("aria-labelledby", "pi-export-title");
  dialog.innerHTML = `
    <h2 id="pi-export-title">Review Pi reply export</h2>
    <p>Save one file in the worktree approved on this host.</p>
    <div class="note"><strong>File</strong><code>VERITAS-review.txt</code></div>
    <div class="field-value" data-pi-reply hidden><h3>Exact reply</h3><p></p></div>
    <p role="status" tabindex="-1">Preparing the exact reply…</p>
    <div class="wrap">
      <button type="button" class="border" data-pi-export-close>Cancel</button>
      <button type="button" class="primary" data-pi-export-save disabled>Save reviewed reply</button>
    </div>`;
  const status = dialog.querySelector("[role=status]");
  const close = dialog.querySelector("[data-pi-export-close]");
  const saveReply = dialog.querySelector("[data-pi-export-save]");
  const reply = dialog.querySelector("[data-pi-reply]");
  let consent;
  let timer;
  let savingReply = false;
  const lookup = new AbortController();
  const ready = () => dialog.open && session.workspace === workspace && db.accounts[me]?.id === actor &&
    chatOpen && !roomOpen && !squadOpen && selectedChat()?.id === target.threadId &&
    piReplyExportAvailable(selectedChat(), message);

  function end() {
    clearTimeout(timer);
    consent = undefined;
    saveReply.disabled = true;
  }
  function expired() {
    end();
    status.textContent = "This approval expired. Close and review the reply again.";
    if (document.activeElement === saveReply) close.focus();
  }
  dialog.addEventListener("cancel", event => {
    if (savingReply) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    lookup.abort();
    end();
    dialog.remove();
    if (!button.isConnected && article.isConnected) article.focus();
  });
  close.onclick = () => cancelReview(dialog);
  document.body.append(dialog);
  openReview(dialog, button);
  dialog.querySelector("h1").focus();

  saveReply.onclick = async () => {
    if (!consent) return;
    if (!ready()) {
      end();
      status.textContent = "This reply is no longer available for export.";
      close.focus();
      return;
    }
    if (Date.now() >= consent.expires) return expired();
    const approval = consent.token;
    end();
    savingReply = true;
    close.disabled = true;
    status.textContent = "Saving the reviewed reply…";
    status.focus();
    try {
      const result = await api("agent/controls", {
        action: "savePiReview", ...target, consent: approval,
      }, AbortSignal.timeout(15000));
      if (!dialog.open) return;
      if (result?.saved !== true || result.filename !== piReplyFilename) throw Error();
      status.textContent = "Saved VERITAS-review.txt.";
    } catch (error) {
      if (!dialog.open) return;
      status.textContent = [403, 404, 409].includes(error.status)
        ? "The host could not confirm this export. Check the approved worktree and VERITAS-review.txt."
        : "Save could not be verified. Check VERITAS-review.txt before trying again.";
    } finally {
      // The host consumes one approval before trying to publish. Retire this
      // control even when the browser cannot confirm the outcome.
      if (session.workspace === workspace && db.accounts[me]?.id === actor) {
        session.piReviewExports = (session.piReviewExports || []).filter(entry => entry.attemptId !== target.attemptId);
        bindPiReplyExports(dock, selectedChat());
      }
      savingReply = false;
      close.disabled = false;
      close.textContent = "Done";
    }
  };

  try {
    const result = await api("agent/controls", {
      action: "previewPiReview", ...target,
    }, AbortSignal.any([lookup.signal, AbortSignal.timeout(15000)]));
    if (!dialog.open) return;
    if (!ready() || result?.filename !== piReplyFilename || typeof result.reply !== "string" ||
        typeof result.consent !== "string" || !result.consent || !Number.isSafeInteger(result.expires)) {
      status.textContent = "This reply is no longer available for export.";
      return;
    }
    if (result.expires <= Date.now()) return expired();
    reply.querySelector("p").textContent = result.reply;
    reply.hidden = false;
    consent = { token: result.consent, expires: result.expires };
    timer = setTimeout(expired, result.expires - Date.now());
    status.textContent = "Review the exact reply before saving.";
    saveReply.disabled = false;
  } catch {
    if (dialog.open) status.textContent = "The host could not prepare this reply. Close and review the current task.";
  }
}
