// Shared by setup and signed-in pages. Setup runs before app.js.
function screenHeader(title, back, tools = "") {
  const header = document.createElement("header");
  header.innerHTML = '<h1 tabindex="-1"></h1><span class="grow"></span>' + tools;
  header.querySelector("h1").textContent = title;
  if (back) header.prepend(back);
  return header;
}

// Use the dialog element for forms, focus and close events only. It stays in
// the document flow. No top layer, floating panel or backdrop.
function cancelReview(panel) {
  if (panel.dispatchEvent(new Event("cancel", { cancelable: true }))) panel.close();
}

// Keep the original nodes and handlers, including disabled states during a save.
function layoutReview(panel) {
  const title = panel.querySelector(":scope > h2, :scope > .bar > h2, :scope > .stack > h2, :scope > .stack > .bar > h2");
  const bar = title?.closest(".bar");
  const about = panel.classList.contains("about-dialog");
  const back = bar?.querySelector("button") || (about && panel.querySelector("button"));
  const header = screenHeader(title?.textContent || panel.getAttribute("aria-label"), null);
  const heading = header.querySelector("h1");
  if (title?.id) heading.id = title.id;
  if (back) {
    const label = back.getAttribute("aria-label") || back.textContent;
    back.type = "button";
    back.className = "icon";
    back.setAttribute("aria-label", label);
    back.title = label;
    back.innerHTML = icons.ArrowLeft;
    header.prepend(back);
  } else if (!panel.hasAttribute("data-save-failure")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon";
    button.setAttribute("aria-label", "Back");
    button.innerHTML = icons.ArrowLeft;
    button.onclick = () => cancelReview(panel);
    header.prepend(button);
  }
  (bar || title)?.remove();
  const content = document.createElement("div");
  content.className = "content screen";
  const body = document.createElement("div");
  body.className = "stack review-body";
  body.append(...panel.childNodes);
  content.append(body);
  panel.append(header, content);
}

function openReview(panel, origin = document.activeElement) {
  if (panel.open) return;
  const previous = [...document.querySelectorAll("body > dialog[open]")].at(-1);
  const top = scrollY;
  panel.dataset.returnScroll = String(top);
  panel.classList.add("review-page");
  const app = panel.parentElement === document.body && document.getElementById("app");
  // The close event runs on a later task. Restore the rail before the next
  // keystroke, even when someone immediately opens another review.
  const closed = new MutationObserver(() => {
    if (panel.open) return;
    closed.disconnect();
    if (app && !document.querySelector("body > dialog[open]"))
      app.querySelector(":scope > aside")?.removeAttribute("inert");
    if (panel.open || document.querySelector("dialog[open]") && !previous?.open) return;
    if (origin?.isConnected && (document.activeElement === document.body || panel.contains(document.activeElement))) {
      origin.focus({ preventScroll: true });
      scrollTo(0, top);
    }
  });
  if (app) layoutReview(panel);
  panel.show();
  closed.observe(panel, { attributes: true, attributeFilter: ["open"] });
  if (app) {
    // The main view is hidden. Only the visible rail needs to leave the tab
    // order. A synchronous transition may focus the next editor before close.
    const rail = app.querySelector(":scope > aside");
    if (rail) rail.inert = true;
  }
  if (panel.parentElement === document.body) scrollTo(0, 0);
  else panel.scrollIntoView({ block: "nearest" });
}

document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const panel = [...document.querySelectorAll("dialog.review-page[open]")].at(-1);
  if (!panel) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  cancelReview(panel);
});
