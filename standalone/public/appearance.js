// Paint the last mode before loading workspace data. Never cache account details.
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
const modeKey = new URLSearchParams(location.search).has("personal")
  ? "vk.personal.mode"
  : "vk.team.mode";
function isDark(prefs) {
  return prefs.systemTheme ? systemTheme.matches : prefs.dark;
}
function paintMode(prefs) {
  document.body.classList.toggle("dark", isDark(prefs));
  try {
    localStorage.setItem(
      modeKey,
      prefs.systemTheme ? "system" : prefs.dark ? "dark" : "light",
    );
  } catch {
    /* Storage may be disabled. The workspace still saves preferences. */
  }
}
let initialMode;
try {
  initialMode = localStorage.getItem(modeKey);
} catch {}
document.body.classList.toggle(
  "dark",
  initialMode === "dark" || (initialMode !== "light" && systemTheme.matches),
);
