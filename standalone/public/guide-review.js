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
// Preview and both downloads share section numbering and normalized captions.
export function guideContent({ format, audience, sections, images }) {
  return {
    title: format + ' for ' + audience,
    rows: sections.map((section, index) => ({
      ...section,
      target: 'guide-section-' + (index + 1),
      label: (index + 1) + '. ' + section.title.replace(/\s+/g, ' ').trim(),
    })),
    figures: guideImages(images).map(({ src, alt }) => ({
      src,
      alt: alt.replace(/\s+/g, ' ').trim() || 'Description needed',
    })),
  };
}

export function renderGuide(draft, type) {
  const content = guideContent(draft);
  const html = type === 'html';
  const escape = (s) =>
    html
      ? s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      : s.replace(/[\\`*_{}[\]()<>#!|~+-]/g, '\\$&');
  const title = escape(content.title);
  const rows = content.rows.map(row => ({ ...row, label: escape(row.label) }));
  const contents =
    rows.length > 1
      ? html
        ? '<nav aria-label="Contents"><ol role="list" style="list-style:none;padding:0">' +
          rows.map((r) => '<li><a href="#' + r.target + '">' + r.label + '</a></li>').join('') +
          '</ol></nav>'
        : rows.map((r) => '- [' + r.label + '](#' + r.target + ')').join('\n') + '\n\n'
      : '';
  const body = rows
    .map(({ label, target, gap, body, source }) => {
      const warning = gap
        ? html
          ? '<p><strong>Needs review</strong></p>'
          : '**Needs review**\n\n'
        : '';
      return html
        ? '<section><h2 tabindex="-1" id="' +
            target +
            '">' +
            label +
            '</h2>' +
            warning +
            '<p>' +
            escape(body) +
            '</p><small>' +
            escape(source) +
            '</small></section>'
        : '<a id="' + target + '"></a>\n\n## ' + label + '\n\n' + warning + escape(body) + '\n\n' + escape(source);
    })
    .join('\n\n');
  const figures = content.figures.map(({ src, alt }) => {
    const text = escape(alt);
    return html
      ? '<figure style="margin:1rem 0"><img style="max-width:100%;height:auto" alt="' +
          text.replaceAll('"', '&quot;') + '" src="' + src + '"></figure>'
      : '\n\n![' + text + '](' + src + ')\n\n' + text;
  }).join('');
  return html
    ? '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        title +
        '</title><style>:root{color-scheme:light dark}body{max-width:44rem;margin:auto;padding:1rem;font:1rem/1.5 system-ui;overflow-wrap:anywhere}p{white-space:pre-wrap}a{display:inline-block;padding:.25rem 0}h2{scroll-margin-top:1rem}</style><main><h1>' +
        title +
        '</h1>' +
        contents +
        body + figures +
        '</main></html>'
    : '# ' + title + '\n\n' + contents + body + figures + '\n';
}

// English source checks catch literal changes. A reader still checks the meaning.
const facts =
  /(?:[$€£])?\d+(?:[.,:/-]\d+)*(?:\s?(?:%|kg|mg|ml|km|mm|gb|mb|hours?|minutes?|days?|weeks?|months?|years?|usd|eur)(?![a-z]))?|\b(?:january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|must|shall|required|optional|should|cannot|unless|except|never|not|only|before|after|per\s+\w+)\b/gi;
const protectedTerms = (text) =>
  (text.match(facts) || []).map((v) => v.toLowerCase().replace(/\s/g, '')).join('|');
const failure = /\b(fails?|failed|failure|error|unable)\b/i;
const remedy = /\b(retry|restore|contact|ask|stop|reopen|recover|restart|roll back)\b/i;
const recoverySection = (s) => s.title === 'Recovery' || s.title === 'Rollback';

export function checkGuide({ sections, images }) {
  for (const { alt } of guideImages(images)) {
    if (!alt.trim()) throw Error('Describe what each image shows before sharing.');
  }
  const usable = sections.filter((s) => s.body.trim() && (!s.gap || s.text !== s.body));
  for (const s of sections) {
    if (s.pending) throw Error(s.title + ' · Resolve the source change before sharing this guide.');
    if (s.gap || !s.text) continue;
    if (
      (recoverySection(s) && !s.body.trim()) ||
      (failure.test(s.text) && remedy.test(s.text) && !remedy.test(s.body))
    )
      throw Error(s.title + ' · Restore the recovery step from ' + s.source + ' before sharing.');
    if (protectedTerms(s.text) !== protectedTerms(s.body))
      throw Error(
        s.title +
          ' · Check dates, amounts, units, conditions and obligations against ' +
          s.source +
          '. Restore the original terms before sharing.'
      );
  }
  if (
    usable.some((s) => s.title === 'Failure' || failure.test(s.body)) &&
    !usable.some((s) => recoverySection(s) || (s.title !== 'Owner' && remedy.test(s.body)))
  )
    throw Error('Add a recovery step. Tell the reader how to resume or who to contact.');
}

// Only local raster data belongs in a portable guide. Recheck imported drafts too.
export function guideImages(images = []) {
  if (!Array.isArray(images) || images.length > 12) throw Error('Use up to 12 guide images.');
  return images.map(image => {
    if (typeof image?.src !== 'string' ||
        !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(image.src) ||
        typeof image.alt !== 'string' || image.alt.length > 500)
      throw Error('Choose a valid guide image.');
    return { src: image.src, alt: image.alt };
  });
}
