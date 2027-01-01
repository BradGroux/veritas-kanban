import { z } from 'zod';
import { stamp } from './demo-media.js';
const escape = (s) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const text = z.string().trim().min(1).max(500);
const section = z.strictObject({
  index: z.int().nonnegative(),
  title: text,
  action: text,
  outcome: text,
  note: z.string().max(2000),
  alt: z.string().max(500),
});
export function guide(take, selection) {
  const steps = z.array(section).min(1).max(take.chapters.length).parse(selection);
  const seen = new Set();
  const plan = { ...take.plan, steps: [] };
  const images = [];
  const parts = steps.map((s) => {
    const chapter = take.chapters[s.index];
    if (!chapter || seen.has(s.index)) throw Error('Choose distinct chapters.');
    seen.add(s.index);
    plan.steps.push({ ...take.plan.steps[s.index], caption: s.action, expected: s.outcome });
    const src = 'step-' + (s.index + 1) + '.jpg';
    if (s.alt.trim()) images.push([src, take.stills[s.index]]);
    return (
      '<section><h2>' +
      escape(s.title) +
      '</h2><p>' +
      escape(s.action) +
      '</p><p>Look for “' +
      escape(s.outcome) +
      '”.</p>' +
      (s.note ? '<p>' + escape(s.note) + '</p>' : '') +
      (s.alt.trim() ? '<img src="' + src + '" alt="' + escape(s.alt) + '">' : '') +
      '<p><a href="demo.mp4#t=' +
      chapter.time.toFixed(3) +
      '">Watch at ' +
      stamp(chapter.time) +
      '</a></p></section>'
    );
  });
  const title = escape(take.plan.goal);
  // Chrome treats sibling files as separate origins when a guide opens from disk.
  const track =
    'data:text/vtt;charset=utf-8;base64,' + Buffer.from(take.captions).toString('base64');
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    title +
    '</title><style>body{font:1rem/1.5 system-ui;color-scheme:light dark;max-width:44rem;margin:auto;padding:1.5rem;overflow-wrap:anywhere}img,video{max-width:100%}section{padding-block:1rem;border-bottom:1px solid GrayText}p{white-space:pre-wrap}</style><main><h1>' +
    title +
    '</h1><p>Browser recording' +
    (take.viewport ? ' · ' + escape(take.viewport) : '') +
    (take.revision ? ' · App fingerprint ' + escape(take.revision.slice(0,12)) : '') +
    '</p><video controls src="demo.mp4"><track kind="captions" label="English" src="' +
    track +
    '" srclang="en"></video>' +
    parts.join('') +
    '</main></html>';
  return { html, images, plan, steps };
}
