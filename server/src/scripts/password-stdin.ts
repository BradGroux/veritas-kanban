export async function passwordFromStdin() {
  if (process.stdin.isTTY) throw new Error('Use protected stdin');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 74) throw new Error('Password too long');
    chunks.push(chunk);
  }
  const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(Buffer.concat(chunks))
    .replace(/\r?\n$/, '');
  if (/[\r\n]/.test(value)) throw new Error('Expected one line');
  return value;
}
