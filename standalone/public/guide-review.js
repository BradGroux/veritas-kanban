export function advice(text) {
  const items = [];
  if (/\b(?:TBD|ASAP|TBC|EOD|ETA|soon|normally|as appropriate)\b/i.test(text))
    items.push('Explain the term or give the reader a specific instruction.');
  if (
    /\b(?:tomorrow|yesterday|today|next (?:week|month|Friday)|by Friday|end of (?:day|week))\b/i.test(
      text
    )
  )
    items.push('Give the exact date and time zone when the deadline matters.');
  if (
    /\b(?:fails?|failure|error|unable|cannot|exception)\b/i.test(text) &&
    !/\b(?:retry|restore|contact|ask|stop|reopen|recover)\b/i.test(text)
  )
    items.push('Explain what the reader can do if this fails.');
  if (text.split(/[.!?]/).some((s) => s.trim().split(/\s+/).length > 30))
    items.push('Can you split this sentence without changing its meaning?');
  return items;
}
export function review(section, field) {
  section.querySelector('[data-suggestions]')?.remove();
  const group = document.createElement('div');
  group.dataset.suggestions = '';
  group.className = 'stack';
  for (const item of advice(field.value)) {
    const row = document.createElement('div');
    row.className = 'wrap';
    row.textContent = item;
    for (const name of ['Edit', 'Dismiss']) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = name;
      b.onclick = () => (name === 'Edit' ? field.focus() : row.remove());
      row.append(b);
    }
    group.append(row);
  }
  field.oninput = () => group.remove();
  section.append(group);
  return group.childElementCount;
}
export function renderGuide({ format, audience, sections }, type) {
  const html = type === 'html';
  const escape = (s) =>
    html
      ? s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      : s.replace(/[\\`*_{}[\]()<>#!|~+-]/g, '\\$&');
  const title = escape(format + ' for ' + audience);
  const body = sections
    .map((s) => {
      const label = escape(s.title + (s.gap ? ' · Needs review' : ''));
      const text = escape(s.body);
      const source = escape(s.source);
      return html
        ? '<section><h2>' +
            label +
            '</h2><p>' +
            text +
            '</p><small>' +
            source +
            '</small></section>'
        : '## ' + label + '\n\n' + text + '\n\n' + source;
    })
    .join('\n\n');
  return html
    ? '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        title +
        '</title><style>body{max-width:44rem;margin:auto;padding:1rem;font:1rem/1.5 system-ui;overflow-wrap:anywhere}p{white-space:pre-wrap}</style><main><h1>' +
        title +
        '</h1>' +
        body +
        '</main></html>'
    : '# ' + title + '\n\n' + body + '\n';
}
