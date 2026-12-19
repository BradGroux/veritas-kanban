import { recoverSnapshot } from '../storage/sqlite/recover-snapshot.js';
const args = process.argv.slice(2);
const prepare = args[0] === '--prepare-owner-setup';
if (prepare) args.shift();
const [source, parent, tasks, extra] = args;
if (!source || !parent || extra) {
  console.error(
    'Usage: pnpm recover-snapshot [--prepare-owner-setup] <offline SQLite snapshot> <existing private directory> [offline tasks directory]'
  );
  process.exitCode = 2;
} else {
  try {
    const file = recoverSnapshot(source, parent, tasks, prepare ? 'prepare-owner-setup' : 'review');
    if (prepare)
      console.log(
        'Fresh owner setup required. Keep the new root isolated and use direct loopback only.'
      );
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
