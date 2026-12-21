// The portable file only contains bounded choices. Never serialize a profile or a workspace.
const board = {
  layout: "project",
  compact: false,
  expanded: false,
  due: true,
  owner: true,
  checks: true,
  activity: true,
};
const defaults = {
  dark: false,
  systemTheme: false,
  highlight: 0,
  notify: true,
  hideDemos: false,
  hideHelp: false,
  boardDefaults: board,
};
function exact(value, shape) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(shape).length &&
    Object.keys(shape).every((key) => Object.hasOwn(value, key))
  );
}
function validGroup(value, shape) {
  return (
    exact(value, shape) &&
    Object.keys(shape).every((key) => {
      if (key === "boardDefaults") return validGroup(value[key], board);
      if (key === "layout")
        return ["project", "cards", "list"].includes(value[key]);
      if (key === "highlight")
        return (
          Number.isInteger(value[key]) && value[key] >= 0 && value[key] < 6
        );
      return typeof value[key] === "boolean";
    })
  );
}
export function validate(file) {
  if (
    !exact(file, { format: 0, version: 0, settings: 0 }) ||
    file.format !== "veritas-settings" ||
    file.version !== 1 ||
    !validGroup(file.settings, defaults)
  )
    throw Object.assign(
      Error("Choose an unmodified Veritas settings file (version 1)."),
      { status: 400 },
    );
  return file.settings;
}
export function snapshot(prefs = {}) {
  const pick = (src, shape) =>
    Object.fromEntries(
      Object.entries(shape).map(([key, fallback]) => [
        key,
        src?.[key] ?? fallback,
      ]),
    );
  const settings = pick(prefs, defaults);
  settings.boardDefaults = pick(prefs.boardDefaults, board);
  const file = { format: "veritas-settings", version: 1, settings };
  validate(file);
  return file;
}
export function canWrite(account) {
  return ["owner", "admin", "member", "reviewer", "viewer"].includes(
    account?.role,
  );
}
export function proposed(account, request) {
  if (
    !canWrite(account) ||
    request.actor !== account.id ||
    request.role !== account.role
  )
    throw Object.assign(Error("Your access changed. Reopen Settings."), {
      status: 403,
    });
  const { operation, confirmed, file } = request;
  if (
    !["import", "reset"].includes(operation) ||
    confirmed !== true ||
    (operation === "reset" && file !== undefined)
  )
    throw Object.assign(Error("Confirm the settings change first."), {
      status: 400,
    });
  return operation === "reset" ? snapshot().settings : validate(file);
}
