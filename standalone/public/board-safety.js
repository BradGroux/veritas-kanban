// A personal board lives in one place. Ask the browser to keep it, say where it
// is, and remind its owner to keep a copy. Dates stay on this device.
const boardSafety = (() => {
  const month = 30 * 86400000;
  const inMacApp = () => location.hostname === "personal.veritas.invalid";
  const place = () => inMacApp()
    ? "This board is saved in the VERITAS app on this Mac. Your other devices don’t have a copy."
    : "This board is saved only in this browser on this computer. Clearing this site’s data deletes it.";
  const key = () => "vk.boardSafety." + session.workspace;
  let asking;
  function read() {
    try {
      return JSON.parse(localStorage.getItem(key())) || {};
    } catch {
      return {};
    }
  }
  function write(values) {
    try {
      localStorage.setItem(key(), JSON.stringify({ ...read(), ...values }));
    } catch {
      // Without storage the reminder returns. The board itself is unaffected.
    }
  }
  const ownTasks = () => db.tasks.filter((t) => db.demoIds?.[t.p] == null).length;
  // Resolves true, false, or undefined when the browser can't say.
  async function isProtected() {
    try {
      return await navigator.storage.persisted();
    } catch {}
  }
  async function protect() {
    write({ asked: Date.now() });
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  function due() {
    const { saved, revision, dismissed } = read();
    if (ownTasks() < 3) return false;
    if (saved && session.revision === revision) return false;
    const last = Math.max(saved || 0, dismissed || 0, new Date(session.restoredAt ?? 0).getTime() || 0);
    return Date.now() - last > month;
  }
  let notice;
  function update() {
    if (!browserBoard || ending) return;
    // Ask once, after the first task of their own. A refusal never blocks work.
    if (!inMacApp() && !asking && ownTasks() && !read().asked)
      asking = isProtected().then((kept) => kept || protect()).catch(() => {});
    const show = ["project", "mine"].includes(page) && !screens.length && due();
    if (!show) {
      notice?.remove();
      notice = null;
      return;
    }
    if (notice?.isConnected) return;
    const { saved } = read();
    notice = document.createElement("section");
    notice.className = "wrap board-safety";
    notice.setAttribute("aria-label", "Board backup");
    notice.innerHTML = `<p class="grow">${place()} ${saved ? "Your last backup was " + esc(new Date(saved).toLocaleDateString()) + "." : "Keep a backup file so you can restore it."}</p>
      <button type="button" class="border" data-backup>Download backup</button><button type="button" data-later>Not now</button>`;
    notice.querySelector("[data-backup]").onclick = () => {
      go("settings", 4);
      app.querySelector("vk-backup button").click();
    };
    notice.querySelector("[data-later]").onclick = () => {
      write({ dismissed: Date.now() });
      update();
      app.querySelector("main h1, main button")?.focus({ preventScroll: true });
    };
    draftShelf.notices.append(notice);
  }
  function saved() {
    write({ saved: Date.now(), revision: session.revision });
    for (const el of document.querySelectorAll("vk-storage-status")) el.safety?.();
  }
  return { update, saved, read, place, inMacApp, isProtected, protect };
})();
