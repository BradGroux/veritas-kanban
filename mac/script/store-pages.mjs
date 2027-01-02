// Mirror bundled Help as readable GitHub documents while Pages builds are paused.
import { readFileSync, writeFileSync } from 'node:fs';

const docs = new URL('../../docs/mac/', import.meta.url);
for (const [source, target, footer] of [
  ['index.html', 'README.md', '[Privacy policy](PRIVACY.md)'],
  ['privacy.html', 'PRIVACY.md', '[Mac support](README.md)'],
]) {
  const html = readFileSync(new URL(source, docs), 'utf8');
  let item = 0;
  const body = html
    .split('<main>')[1]
    .split('</main>')[0]
    .trim()
    .split('\n')
    .map((line) => {
      const text = line
        .trim()
        .replaceAll('<strong>', '**')
        .replaceAll('</strong>', '**')
        .replace(/<a href="((?:mailto:|https:\/\/github\.com\/)[^"]+)">([^<]+)<\/a>/g, '[$2]($1)');
      if (text === '<ol>') {
        item = 0;
        return '';
      }
      if (text === '</ol>') return '\n';
      const match = text.match(/^<(h1|h2|li|p)>(.+)<\/\1>$/);
      if (!match || /[<>]/.test(match[2])) throw Error('Review Help markup in ' + source);
      const [, tag, value] = match;
      if (tag === 'li') return ++item + '. ' + value + '\n';
      return { h1: '# ', h2: '## ', p: '' }[tag] + value + '\n\n';
    })
    .join('');
  const recovery = source === 'index.html'
    ? '\nThe [release plan](../v7/rust/README.md) preserves offline Mac work. The coding action is version-specific. Check the requirements for your installed action before removing any tools.\n' +
      '\n[Personal backup and restore](../../standalone/README.md#recover-a-personal-board)\n\n' +
      "```mermaid\nflowchart LR\n  A[Saved personal board] --> B[Private backup file]\n  B --> C{File checks pass?}\n  C -->|No| D[Keep original and retry]\n  C -->|Yes| E[Preview in fresh profile]\n  E --> F[Confirm restore]\n  F --> G[Reload and compare history and files]\n```\n"
    : '';
  const contents = body.replaceAll('&amp;', '&') + footer + '\n' + recovery;
  const dest = new URL(target, docs);
  if (process.argv.includes('--check')) {
    if (readFileSync(dest, 'utf8') !== contents) throw Error('Refresh ' + target);
  } else {
    writeFileSync(dest, contents);
  }
}
