import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile, readFile } from 'node:fs/promises';
const run = promisify(execFile);
export function stamp(seconds) {
  return new Date(Math.floor(seconds * 1000)).toISOString().slice(11, 23);
}
export async function encode(dir, frames, chapters, signal, end = performance.now()) {
  const list = frames
    .map(
      (t, i) =>
        'file ' + i + '.jpg\nduration ' + Math.max(0.04, ((frames[i + 1] ?? end) - t) / 1000)
    )
    .join('\n');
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
      'pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p',
      '-r',
      '25',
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
        stamp(time) +
        ' --> ' +
        stamp(chapters[i + 1]?.time ?? duration) +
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
    duration,
    video: await readFile(dir + '/demo.mp4'),
    captions: 'WEBVTT\n\n' + captions + '\n',
    walkthrough,
  };
}
