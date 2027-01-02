export default async function* report(events) {
  for await (const { type, data } of events) {
    if (['test:pass', 'test:fail'].includes(type)) {
      yield JSON.stringify({
        name: data.name, line: data.line, level: data.nesting, type,
        skip: data.skip, todo: data.todo, durationMs: data.details?.duration_ms,
        error: data.details?.error?.message,
      }) + '\n';
    }
  }
}
