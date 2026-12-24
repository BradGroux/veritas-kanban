/** GitHub heading IDs and standalone named anchors for the ATX headings used in the repository documentation. */
export function markdownHeadingIds(markdown) {
  const ids = new Set();
  let fence;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) {
      fence = marker;
      continue;
    }
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    const anchor = /^ {0,3}<a name="([a-z0-9_-]+)"><\/a>\s*$/.exec(line);
    if (anchor) ids.add(anchor[1]);
    const prefix = /^ {0,3}#{1,6}\s+/.exec(line);
    if (!prefix) continue;
    const heading = line.slice(prefix[0].length).trimEnd();
    // Extract visible Markdown text once. The resulting ID is never used as HTML.
    const parts = [];
    for (const token of heading.matchAll(/<[^<>]*>|!?\[([^\[\]]+)\]\([^()]*\)|[^<!\[]+|./gu)) {
      if (token[1] !== undefined) parts.push(token[1]);
      else if (!token[0].startsWith('<')) parts.push(token[0]);
    }
    const label = parts.join('');
    let end = label.length;
    while (end && label[end - 1] === '#') end--;
    const slug = label.slice(0, end).trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replace(/ /g, '-');
    let id = slug;
    for (let suffix = 1; ids.has(id); suffix++) id = `${slug}-${suffix}`;
    ids.add(id);
  }
  return ids;
}
