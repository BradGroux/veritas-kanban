// Use the dialog element for forms, focus and close events only. It stays in
// the document flow. No top layer, floating panel or backdrop.
function openReview(panel) {
  if (panel.open) return;
  const origin = document.activeElement;
  const previous = [...document.querySelectorAll("body > dialog[open]")].at(-1);
  const top = scrollY;
  panel.dataset.returnScroll = String(top);
  panel.classList.add("review-page");
  const app = panel.parentElement === document.body && document.getElementById("app");
  panel.addEventListener("close", () => {
    if (app && !document.querySelector("body > dialog[open]")) app.inert = false;
    if (panel.open || document.querySelector("dialog[open]") && !previous?.open) return;
    if (origin?.isConnected && document.activeElement === document.body) {
      origin.focus({ preventScroll: true });
      scrollTo(0, top);
    }
  }, { once: true });
  panel.show();
  if (app) app.inert = true;
  if (panel.parentElement === document.body) scrollTo(0, 0);
  else panel.scrollIntoView({ block: "nearest" });
}

document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const panel = [...document.querySelectorAll("dialog.review-page[open]")].at(-1);
  if (!panel) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (panel.dispatchEvent(new Event("cancel", { cancelable: true }))) panel.close();
});
