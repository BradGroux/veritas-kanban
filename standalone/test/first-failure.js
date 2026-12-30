// Node delivers completion events immediately, before ordered reporter output.
export default async function* firstFailure(events) {
  let reported = false;
  for await (const { type, data } of events) {
    if (reported || type !== "test:complete" || data.details?.passed !== false) continue;
    if (data.skip || data.todo) continue;
    reported = true;
    const location = data.file ? ` (${data.file}:${data.line ?? 1})` : "";
    yield `First failure: ${data.name}${location}. Tests continue.\n`;
  }
}
