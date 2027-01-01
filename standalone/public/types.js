const typePalette = {
  Blue: "#3063b2",
  Purple: "#8650ad",
  Green: "#137668",
  Amber: "#96591b",
  Rose: "#c33863",
  Cyan: "#0085a6",
  Indigo: "#5954c9",
  Coral: "#da5540",
  Teal: "#129d92",
  Lime: "#759625",
  Gold: "#d49d12",
  Slate: "#68768e",
};
const typeColors = Object.values(typePalette);
const isHex = (value) => /^#[0-9a-f]{6}$/i.test(value);
function typeColor(i) {
  const saved = db.swatches?.[i];
  return isHex(saved)
    ? saved
    : (typeColors[saved] ?? typeColors[i % typeColors.length]);
}
const typeOrder = () => db.order ?? db.types.map((_, i) => i);
function typeList() {
  return `<div class="stack"><div class="bar"><h2>Workspace task types</h2>${btn("type", "Add type", "Plus", "border")}</div><div id="type-list">${typeOrder()
    .map(
      (i) => `<div class="row type" data-type="${i}">
 <button type="button" class="icon grip" title="Drag to reorder or choose a position" aria-label="Reorder ${esc(db.types[i])}" aria-keyshortcuts="ArrowUp ArrowDown" data-a="position:${i}"><svg width="16" height="20" viewBox="0 0 16 20" fill="currentColor" aria-hidden="true">${[4, 10, 16].map((y) => `<circle cx="5" cy="${y}" r="1.5"/><circle cx="11" cy="${y}" r="1.5"/>`).join("")}</svg></button>
 <div class="grow">${tag({ type: i })}</div>${ib("type:" + i, "Edit " + esc(db.types[i]), "Pencil")}</div>`,
    )
    .join("")}</div></div>`;
}
function finishType(i, handle = false) {
  $("#type-list").parentElement.outerHTML = typeList();
  $(
    i === db.types.length
      ? '[data-a="type"]'
      : `[data-a="${handle ? "position" : "type"}:${i}"]`,
  ).focus();
}
function placeType(i, pos) {
  const order = typeOrder().filter((x) => x !== i);
  order.splice(pos, 0, i);
  db.order = order;
  save();
}
function editType(i, position = false) {
  const prior = $("#edit-type");
  if (prior) {
    prior.elements.title.focus();
    return;
  }
  const color = typeColor(i),
    adding = i === db.types.length;
  const options = Array.from(
    { length: db.types.length + Number(adding) },
    (_, j) =>
      `<option value="${j}" ${(adding ? i : typeOrder().indexOf(i)) === j ? "selected" : ""}>${j + 1}</option>`,
  ).join("");
  const row = adding ? document.createElement("div") : $(`[data-type="${i}"]`);
  if (adding) $("#type-list").prepend(row);
  row.className = "type";
  row.innerHTML = `<form class="stack" id="edit-type" data-form="type:${i}">
 <div class="row"><label class="field grow">Name<input name="title" required value="${esc(db.types[i])}"></label><label class="field">Position<select name="position">${options}</select></label></div>
 ${colorFields(color, db.types[i])}
 <div class="row"><button class="primary">Save</button><button type="button" name="cancel">Cancel</button></div></form>`;
  const f = $("#edit-type"),
    fields = f.elements;
  bindColors(f);
  fields.cancel.onclick = () => finishType(i, position);
  f.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      fields.cancel.click();
    }
  };
  f.onsubmit = (e) => {
    e.stopPropagation();
    e.preventDefault();
    const name = fields.title.value.trim();
    if (
      !name ||
      db.types.some((t, j) => j !== i && t.toLowerCase() === name.toLowerCase())
    ) {
      fields.title.setCustomValidity(
        name ? "This type already exists." : "Enter a name.",
      );
      f.reportValidity();
      return;
    }
    const c = fields.custom.value;
    (db.swatches ??= {})[i] = typeColors.includes(c)
      ? typeColors.indexOf(c)
      : c;
    db.types[i] = name;
    placeType(i, +fields.position.value);
    finishType(i, position);
  };
  (position ? fields.position : fields.title).focus();
}
function moveType(i, pos) {
  if (pos < 0 || pos >= db.types.length) return;
  placeType(i, pos);
  finishType(i, true);
  toast(db.types[i] + " · " + (pos + 1) + " of " + db.types.length);
}
document.addEventListener("keydown", (e) => {
  if (
    !e.target.matches(".grip") ||
    !["ArrowUp", "ArrowDown"].includes(e.key) ||
    $("#edit-type")
  )
    return;
  e.preventDefault();
  const i = +e.target.parentElement.dataset.type;
  moveType(i, typeOrder().indexOf(i) + (e.key === "ArrowUp" ? -1 : 1));
});
document.addEventListener("pointerdown", (e) => {
  const grip = e.target.closest(".grip");
  if (!grip || !e.isPrimary || e.button !== 0 || $("#edit-type")) return;
  const row = grip.parentElement,
    rows = [...row.parentElement.children],
    i = +row.dataset.type;
  let target = row,
    dragging = false;
  // Captured drags can produce a click on the grip after the drop.
  // A fresh pointerdown replaces this handler. Keyboard clicks still work.
  grip.onclick = (event) => {
    if (dragging && event.detail) event.stopPropagation();
  };
  grip.setPointerCapture(e.pointerId);
  grip.onpointermove = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    if (Math.abs(ev.clientY - e.clientY) < 5 && !dragging) return;
    dragging = true;
    row.classList.add("moving");
    target.classList.remove("before", "after");
    target =
      rows.find((r) => r.getBoundingClientRect().bottom > ev.clientY) ??
      rows.at(-1);
    if (target !== row)
      target.classList.add(
        rows.indexOf(target) < rows.indexOf(row) ? "before" : "after",
      );
  };
  grip.onpointerup = grip.onlostpointercapture = grip.onpointercancel = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    grip.onpointermove = grip.onpointerup = grip.onlostpointercapture = grip.onpointercancel = null;
    target.classList.remove("before", "after");
    row.classList.remove("moving");
    if (dragging && ev.type === "pointerup" && target !== row && grip.isConnected)
      moveType(i, rows.indexOf(target));
  };
});

function colorFields(color, name) {
  return `<div class="color-fields stack"><div class="wrap tones" role="group" aria-label="Preset colors">${Object.entries(
    typePalette,
  )
    .map(
      ([name, c]) =>
        `<button type="button" title="${name}" aria-label="${name}" aria-pressed="${c === color}" style="--tone:${c}"></button>`,
    )
    .join("")}</div>
 <div class="wrap"><label class="row">Custom color<input type="color" name="custom" value="${color}"></label><input aria-label="Hex color" name="hex" required pattern="#[A-Fa-f0-9]{6}" title="Enter a color like #3063b2" value="${color}"><span class="tag" style="--c:${color}">${esc(name || "Preview")}</span></div>
</div>`;
}
function bindColors(f) {
  const fields = f.elements,
    preview = f.querySelector(".tag");
  function update(c) {
    if (!isHex(c)) return;
    fields.custom.value = c;
    fields.hex.value = c;
    preview.style.setProperty("--c", c);
    f.querySelectorAll(".tones button").forEach((b, j) =>
      b.setAttribute("aria-pressed", typeColors[j] === c.toLowerCase()),
    );
  }
  fields.hex.oninput = () => update(fields.hex.value);
  fields.custom.oninput = () => update(fields.custom.value);
  fields.title.oninput = () => {
    fields.title.setCustomValidity("");
    preview.textContent = fields.title.value.trim() || "Preview";
  };
  f.querySelectorAll(".tones button").forEach(
    (b, j) => (b.onclick = () => update(typeColors[j])),
  );
}
