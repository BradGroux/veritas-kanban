// Shared pure operation for both the browser exercise and the local worker.
export function openItems(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => /^ *[-*] \[ \] +\S/.test(line))
    .map((line) => line.trim())
    .join('\n');
}
