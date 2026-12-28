// Selected files stay in memory. Only excerpts the author adds enter the draft.
export function referenceSource(root) {
  const body = root.querySelector('[name=body]');
  const box = document.createElement('details');
  box.className = 'project-guide';
  box.innerHTML = `<summary>Add source excerpts ${I('ChevronDown')}</summary><div class="stack">
 <p>Select a text file or a local JSON preview from <code>vk extract</code>. Save only material everyone on this board may read.</p>
 <label class="field">Source preview<input type="file" accept=".txt,.md,.json"></label>
 <div data-parts class="stack"></div><p role="status"></p>
 <div class="wrap"><button class="border" type="button" hidden>Add selected excerpts</button><button type="button">Clear preview</button></div></div>`;
  root.append(box);
  const [add, clear] = box.querySelectorAll('button'),
    file = box.querySelector('input'),
    status = box.querySelector('[role=status]'),
    list = box.querySelector('[data-parts]');
  let generation = 0;
  const reset = () => {
    generation++;
    list.replaceChildren();
    status.textContent = '';
    add.hidden = true;
    add.onclick = null;
    file.value = '';
  };
  clear.onclick = () => {
    reset();
    file.focus();
  };
  file.onchange = async () => {
    const source = file.files[0];
    reset();
    if (!source) return;
    const token = generation;
    try {
      if (source.size > 2 * 1024 * 1024 || !source.size) throw Error();
      const raw = await source.arrayBuffer();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)), (n) =>
        n.toString(16).padStart(2, '0')
      ).join('');
      if (token !== generation || !root.isConnected) return;
      const data = /\.json$/i.test(source.name)
        ? JSON.parse(text)
        : {
            format: 'veritas-extract-1',
            edition: sum,
            name: source.name,
            warnings: [],
            parts: text
              .split(/\r\n?|\n/)
              .map((line, i) => ({ location: 'Line ' + (i + 1), text: line.trim() }))
              .filter((p) => p.text),
          };
      const valid = (x, max) =>
        typeof x === 'string' && !!x.trim() && x.length <= max && !x.includes('\0');
      if (
        data.format !== 'veritas-extract-1' ||
        !valid(data.name, 255) ||
        /[\\/\r\n]/.test(data.name) ||
        !/^[a-f0-9]{64}$/.test(data.edition) ||
        !Array.isArray(data.warnings) ||
        !data.warnings.every((w) => valid(w, 500)) ||
        !Array.isArray(data.parts) ||
        data.parts.length > 1000 ||
        !data.parts.every((p) => valid(p.location, 200) && valid(p.text, 160000))
      )
        throw Error();
      const line = (value) => {
        const el = document.createElement('p');
        el.className = 'delivery-copy';
        el.textContent = value;
        list.append(el);
      };
      line(data.name + ' · SHA-256 ' + data.edition);
      if (/\.json$/i.test(source.name))
        line('The preview reports this edition. Compare it with the original before saving.');
      for (const warning of data.warnings) line(warning);
      const choices = data.parts.map((part) => {
        const label = document.createElement('label');
        label.className = 'check';
        label.innerHTML = '<input type="checkbox"><span class="delivery-copy"></span>';
        label.lastChild.textContent = part.location + '\n' + part.text;
        list.append(label);
        return label.firstChild;
      });
      if (!choices.length) {
        status.textContent = 'No readable excerpts.';
        return;
      }
      add.hidden = false;
      add.onclick = () => {
        const picked = data.parts.filter((p, i) => choices[i].checked);
        if (!picked.length) {
          status.textContent = 'Choose an excerpt.';
          return;
        }
        const chunks = [
          ...new Set(
            picked.map((p) =>
              [data.name + ' · ' + p.location, 'SHA-256 ' + data.edition, p.text].join('\n')
            )
          ),
        ].filter((x) => !body.value.includes(x));
        if (!chunks.length) {
          status.textContent = 'These excerpts are already in the draft.';
          return;
        }
        const next = [body.value, ...chunks].filter(Boolean).join('\n\n');
        if (next.length > body.maxLength) {
          status.textContent = 'Choose fewer excerpts to fit the reference.';
          return;
        }
        body.value = next;
        body.dispatchEvent(new Event('input', { bubbles: true }));
        status.textContent = 'Added to the draft. Review the reference before saving.';
      };
    } catch {
      if (token === generation)
        status.textContent =
          'Choose a UTF-8 text file or a VERITAS preview up to 2 MiB with at most 1,000 excerpts.';
    }
  };
}
