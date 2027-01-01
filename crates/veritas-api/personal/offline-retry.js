// Included in the native browser shell. IndexedDB and the old cache remain in place
// until the browser finishes installing and activates a complete replacement shell.
let offlineRetry = null;

document.addEventListener("click", (event) => {
  if (event.target instanceof Element && event.target.closest("[data-offline-retry]")) offlineRetry?.();
});

async function prepareOffline() {
  const ready = "Ready to reopen offline. Bookmark this personal board in this browser.";
  const checking = "Checking the offline update…";
  const unavailable = "Leave this tab open to work offline. This browser couldn’t save the app for reopening.";
  const previous = "The offline update stopped. Your previous offline copy is ready.";
  const retryHelp = "The offline update stopped. Keep this tab open and retry when you’re online.";
  const scope = new URL("/personal/", location.origin).href;
  const script = new URL("/personal/worker.js", location.origin).href;
  const legacyScript = new URL("/personal-worker.js", location.origin).href;
  const legacyScope = new URL("/?personal", location.origin).href;
  const originScope = new URL("/", location.origin).href;
  let retried = false;
  let timer;
  let registration;

  function status(text, control = null) {
    offlineStatus = text;
    offlineRetry = control;
    const indicator = document.getElementById("offline-status");
    if (indicator) indicator.textContent = text;
    const button = document.querySelector("[data-offline-retry]");
    if (button) button.hidden = !control;
  }

  function personalDocument() {
    return location.pathname === "/personal/";
  }

  function usesScript(candidate, expected) {
    const workers = [candidate?.active, candidate?.installing, candidate?.waiting].filter(Boolean);
    return workers.length > 0 && workers.every((worker) => worker.scriptURL === expected);
  }

  function matches(candidate) {
    return candidate?.scope === scope && usesScript(candidate, script);
  }

  function legacy(candidate) {
    // WebKit can report the query-scoped worker as `/` after a cold restart.
    // It can remain installed, but only the exact path-scoped worker can update.
    return (candidate?.scope === legacyScope || candidate?.scope === originScope) &&
      usesScript(candidate, legacyScript);
  }

  function stopped() {
    clearTimeout(timer);
    status(registration?.active ? previous : unavailable);
  }

  async function retry() {
    if (retried) return;
    if (!navigator.onLine) {
      status(retryHelp, retry);
      return;
    }
    retried = true;
    status(checking);
    const deadline = performance.now() + 8000;
    timer = setTimeout(stopped, 8000);
    try {
      const effective = await navigator.serviceWorker.getRegistration(location.href);
      if (performance.now() >= deadline || !personalDocument() ||
          !matches(registration) || !matches(effective) || !registration.active) {
        stopped();
        return;
      }
      await registration.update();
      if (!registration.installing && !registration.waiting && offlineStatus === checking) {
        clearTimeout(timer);
        status(ready);
      }
    } catch {
      stopped();
    }
  }

  const watched = new WeakSet();
  function watch(worker) {
    if (!worker || watched.has(worker)) return;
    watched.add(worker);
    function changed() {
      if (worker.state === "activated") {
        clearTimeout(timer);
        status(ready);
      } else if (worker.state === "redundant") {
        clearTimeout(timer);
        if (matches(registration) && registration.active && !retried) status(retryHelp, retry);
        else stopped();
      }
    }
    worker.addEventListener("statechange", changed);
    changed();
  }

  try {
    if (!personalDocument()) return status(unavailable);
    const existing = await navigator.serviceWorker.getRegistration(location.href);
    const reusable = matches(existing);
    if (reusable) {
      registration = existing;
    } else {
      if (existing && !legacy(existing)) return status(unavailable);
      const registered = await navigator.serviceWorker.getRegistrations();
      const controller = navigator.serviceWorker.controller;
      if (registered.some((worker) => !legacy(worker)) ||
          (controller && controller.scriptURL !== legacyScript)) return status(unavailable);
      registration = await navigator.serviceWorker.register(script, {
        scope, updateViaCache: "none",
      });
    }
    if (!matches(registration)) return stopped();
    registration.addEventListener("updatefound", () => watch(registration.installing));
    // An active worker can be the previous edition. Let the update check
    // select any replacement before announcing that this edition is ready.
    if (reusable && registration.active && !registration.installing && !registration.waiting) {
      await registration.update();
    }
    watch(registration.installing || registration.waiting || registration.active);
  } catch {
    if (matches(registration) && registration.active && !retried) status(retryHelp, retry);
    else stopped();
  }
}
