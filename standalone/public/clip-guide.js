// Chromium can keep both cues active after a seek to their shared boundary.
// Leave one WebVTT tick between cues without moving a chapter or the last frame.
export function captionRange(start, next, limit) {
  const first = Math.floor(start * 1000);
  const boundary = Math.floor(next * 1000);
  const end = Math.min(Math.floor(limit * 1000), boundary > first + 1 ? boundary - 1 : boundary);
  const stamp = ms => new Date(ms).toISOString().slice(11, 23);
  return stamp(first) + ' --> ' + stamp(end);
}

export async function fingerprint(blob) {
  const bytes = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function clipGuide(value, id) {
  const invalid = () => {
    throw Error('Choose the guide.json saved with this video.');
  };
  const text = (s, max) => typeof s === 'string' && s.length <= max && s.trim();
  if (
    !value ||
    value.version !== 1 ||
    value.video !== id ||
    !text(value.title, 240) ||
    !text(value.audience, 240) ||
    !Array.isArray(value.steps) ||
    !value.steps.length ||
    value.steps.length > 100
  )
    invalid();
  const times = new Set();
  const steps = value.steps.map((step) => {
    if (!step || typeof step !== 'object') invalid();
    const { time, title, action, outcome, note } = step;
    if (
      !Number.isFinite(time) ||
      time < 0 ||
      time >= 86400 ||
      times.has(time) ||
      ![title, action, outcome].every((s) => text(s, 500)) ||
      typeof note !== 'string' ||
      note.length > 2000
    )
      invalid();
    times.add(time);
    return { time, title, action, outcome, note };
  });
  if (value.start !== undefined && !times.has(value.start)) invalid();
  return {
    version: 1,
    video: id,
    title: value.title,
    audience: value.audience,
    steps,
    ...(value.start === undefined ? {} : { start: value.start }),
  };
}
export function renderChapters(item, guide, seek) {
  const panel = document.createElement('details');
  panel.className = 'project-guide';
  const summary = document.createElement('summary');
  summary.textContent = guide.title + ' · ' + guide.audience;
  panel.append(summary);
  for (const step of guide.steps) {
    const section = document.createElement('section');
    section.className = 'stack section';
    const h = document.createElement('h3');
    h.textContent = step.title;
    section.append(h);
    for (const line of [step.action, 'Look for “' + step.outcome + '”.', step.note]) {
      if (!line) continue;
      const p = document.createElement('p');
      p.textContent = line;
      section.append(p);
    }
    const row = document.createElement('div');
    row.className = 'wrap';
    const b = document.createElement('button');
    b.className = 'border';
    b.type = 'button';
    b.textContent = 'Play at ' + new Date(step.time * 1000).toISOString().slice(11, 19);
    b.onclick = () => seek(step.time);
    row.append(b);
    section.append(row);
    panel.append(section);
  }
  item.append(panel);
}

// Quotes and brackets often surround paths in an instruction or expected result.
export function hasLocalPath(text) {
  return /\bfile:|\\|(?:^|[\s"'“‘(\[<=:])(?:~?\/|\.\.?\/|[a-z]:\/)/im.test(text.replace(/\bhttps?:\/\//gi, "https-"));
}
