import { recoverSnapshot } from '../storage/sqlite/recover-snapshot.js';
const [source, parent, tasks, extra] = process.argv.slice(2);
if (!source || !parent || extra) {
  console.error(
    'Usage: pnpm recover-snapshot <offline SQLite snapshot> <existing private directory> [offline tasks directory]'
  );
  process.exitCode = 2;
} else {
  try {
    const file = recoverSnapshot(source, parent, tasks);
    console.log('Offline recovery copy created at', file);
    console.log(
      'Sign-in grants and instance configuration were removed. Keep this copy offline until operator review.'
    );
  } catch (error) {
    console.error(
      'Recovery stopped. Keep the original snapshot and discard any incomplete copy after review.',
      error instanceof Error ? error.message : ''
    );
    process.exitCode = 1;
  }
}
