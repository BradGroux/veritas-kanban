import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile } from 'node:fs/promises';
import { captionRange } from './public/clip-guide.js';
const run = promisify(execFile);
export function stamp(seconds) {
  return new Date(Math.floor(seconds * 1000)).toISOString().slice(11, 23);
}
export async function encode(dir, frames, captured, signal, end = performance.now()) {
  // Each picture lasts at least one frame. A quick capture can therefore
  // play longer than it took to record. Use the same clock for every export.
  const fps = 25;
  const chapters = [];
  let elapsed = 0;
  const list = frames.map((time, i) => {
    const next = captured[chapters.length];
    if (next && next.time <= (time - frames[0]) / 1000) {
      chapters.push({ ...next, time: Math.round(elapsed * fps) / fps });
    }
    const duration = Math.max(1 / fps, ((frames[i + 1] ?? end) - time) / 1000);
    elapsed += duration;
    return 'file ' + i + '.jpg\nduration ' + duration;
  }).join('\n');
  if (!chapters.length || chapters.length !== captured.length)
    throw Error('Check the recording chapter times.');
  await writeFile(dir + '/frames.txt', list + '\nfile ' + (frames.length - 1) + '.jpg\n');
  const opts = { cwd: dir, signal, timeout: 180000 };
  await run(
    'ffmpeg',
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '1',
      '-i',
      'frames.txt',
      '-vf',
      // Sample the concat timestamps explicitly. Output -r can repeat the
      // final still for an extra interval when the presenter pauses.
      'fps=' + fps + ':round=near,pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p',
      '-frames:v',
      String(Math.round(elapsed * fps)),
      '-c:v',
      'libx264',
      '-movflags',
      '+faststart',
      'demo.mp4',
    ],
    opts
  );
  const duration = Number(
    (
      await run(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', 'demo.mp4'],
        opts
      )
    ).stdout
  );
  if (!Number.isFinite(duration) || duration <= chapters.at(-1).time)
    throw Error('Check the video duration.');
  const captions = chapters
    .map(
      ({ time, caption }, i) =>
        captionRange(time, chapters[i + 1]?.time ?? Infinity, duration) +
        '\n' +
        caption.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    )
    .join('\n\n');
  const walkthrough = chapters
    .map(
      ({ time, caption, expected }, i) =>
        i + 1 + '. ' + stamp(time) + ' ' + caption + (expected ? '\n   Look for “' + expected + '”.' : '')
    )
    .join('\n\n');
  return {
    chapters,
    duration,
    video: await readFile(dir + '/demo.mp4'),
    captions: 'WEBVTT\n\n' + captions + '\n',
    walkthrough,
  };
}
