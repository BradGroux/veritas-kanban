// Selected files stay in memory. Only excerpts the author adds enter the draft.
export function referenceSource(root) {
  const body = root.querySelector('[name=body]');
  const box = document.createElement('details');
  box.className = 'project-guide';
  box.innerHTML = `<summary>Add source excerpts ${I('ChevronDown')}</summary><div class="stack">
 <p>Choose a UTF-8 text file or a JSON preview from <code>vk extract</code>, up to 2 MiB and 1,000 excerpts. Save only material everyone on this board may read.</p>
 <label class="field">Source preview<input type="file" accept=".txt,.md,.json"></label>
 <div data-parts class="stack"></div><p role="status"></p>
 <div class="wrap"><button class="border" type="button" hidden>Add selected excerpts</button><button type="button">Clear preview</button></div></div>`;
  root.append(box);
  const [add, clear] = box.querySelectorAll('button'),
    file = box.querySelector('input'),
    status = box.querySelector('[role=status]'),
    list = box.querySelector('[data-parts]');
  const revision = document.createElement('section');
  revision.className = 'section stack';
  revision.hidden = true;
  list.after(revision);
  let generation = 0;
  let active;
  const read = async (source) => {
    active?.abort();
    const reader = new FileReader();
    active = reader;
    clear.textContent = 'Cancel reading';
    status.textContent = 'Reading source…';
    const timeout = setTimeout(() => reader.abort(), 10000);
    try {
      return await readSource(source, reader);
    } finally {
      clearTimeout(timeout);
      if (reader === active) {
        active = null;
        clear.textContent = 'Clear preview';
        status.textContent = '';
      }
    }
  };
  const reset = () => {
    generation++;
    active?.abort();
    active = null;
    clear.textContent = 'Clear preview';
    list.replaceChildren();
    revision.replaceChildren();
    revision.hidden = true;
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
      const data = await read(source);
      if (token !== generation || !root.isConnected) return;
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
      const chunk = (part) =>
        [data.name + ' · ' + part.location, 'SHA-256 ' + data.edition, part.text].join('\n');
      const original = body.value;
      const exact = (part) => {
        const text = chunk(part),
          at = original.indexOf(text);
        return (
          at >= 0 &&
          at === original.lastIndexOf(text) &&
          (!at || original.slice(at - 2, at) === '\n\n') &&
          (at + text.length === original.length ||
            original.slice(at + text.length, at + text.length + 2) === '\n\n')
        );
      };
      const present = data.parts.filter(exact);
      if (present.length) {
        revision.hidden = false;
        revision.innerHTML = `<h3>Revise an excerpt</h3>
          <label class="field">Original excerpt<select></select></label>
          <p class="delivery-copy"></p>
          <div class="wrap"><button type="button" class="border">Choose replacement</button><button type="button">Remove from draft</button></div>`;
        const picker = revision.querySelector('select');
        present.forEach((part, i) => picker.add(new Option(part.location, String(i))));
        const preview = revision.querySelector('p');
        const [replace, remove] = revision.querySelectorAll('button');
        let prior;
        picker.onchange = () => {
          prior = chunk(present[Number(picker.value)]);
          preview.textContent = prior;
        };
        picker.onchange();
        const apply = (next) => {
          if (generation !== token || !root.isConnected || body.value !== original) {
            status.textContent = 'The draft changed. Select the original file again.';
            return;
          }
          if (next && original.includes(next)) {
            status.textContent = 'This excerpt is already in the draft.';
            return;
          }
          const start = original.indexOf(prior);
          const end = start + prior.length;
          const left = !next && start ? start - 2 : start;
          const right = !next && !start && end < original.length ? end + 2 : end;
          const updated = original.slice(0, left) + next + original.slice(right);
          if (updated.length > body.maxLength) {
            status.textContent = 'The replacement is too long for this reference.';
            return;
          }
          body.value = updated;
          body.dispatchEvent(new Event('input', { bubbles: true }));
          reset();
          status.textContent = 'Review the changed draft before saving.';
          body.focus();
          body.setSelectionRange(left, left + next.length);
        };
        remove.onclick = () => apply('');
        replace.onclick = () => {
          const selected = prior;
          const input = document.createElement('label');
          input.className = 'field';
          input.innerHTML = 'Replacement preview<input type="file" accept=".txt,.md,.json">';
          revision.replaceChildren(preview, input);
          const loader = input.querySelector('input');
          const output = document.createElement('div');
          output.className = 'stack';
          revision.append(output);
          let attempt = 0;
          loader.onchange = async () => {
            const request = ++attempt;
            const replacement = loader.files[0];
            loader.value = '';
            output.replaceChildren();
            if (!replacement) return;
            try {
              const next = await read(replacement);
              if (generation !== token || request !== attempt || !output.isConnected) return;
              if (!next.parts.length) throw Error();
              const select = document.createElement('label');
              select.className = 'field';
              select.innerHTML = 'New excerpt<select></select>';
              const options = select.querySelector('select');
              next.parts.forEach((part, i) => options.add(new Option(part.location, String(i))));
              const text = document.createElement('p');
              text.className = 'delivery-copy';
              const controls = document.createElement('div');
              controls.className = 'wrap';
              controls.innerHTML = '<button type="button" class="border">Replace in draft</button>';
              options.onchange = () => {
                const part = next.parts[Number(options.value)];
                const value = [
                  next.name + ' · ' + part.location,
                  'SHA-256 ' + next.edition,
                  part.text,
                ].join('\n');
                text.textContent = value;
                controls.firstChild.disabled = selected === value;
                controls.firstChild.onclick = () => apply(value);
              };
              options.onchange();
              for (const warning of next.warnings) {
                const line = document.createElement('p');
                line.textContent = warning;
                output.append(line);
              }
              output.append(select, text, controls);
              status.textContent = 'Check the new location, text and edition against the original.';
            } catch (error) {
              if (generation === token && request === attempt)
                status.textContent = error.name === 'AbortError'
                  ? 'Reading took too long. Select the replacement again.'
                  : 'Choose a readable text file or a VERITAS preview.';
            }
          };
          loader.focus();
        };
      } else if (original.includes(data.name + ' · ')) {
        line(
          'Check the earlier edition. For a replacement, select the original source first. Edit changed excerpts by hand.'
        );
      }
      add.hidden = false;
      add.onclick = () => {
        const picked = data.parts.filter((p, i) => choices[i].checked);
        if (!picked.length) {
          status.textContent = 'Choose an excerpt.';
          return;
        }
        const chunks = [...new Set(picked.map(chunk))].filter((x) => !body.value.includes(x));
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
    } catch (error) {
      if (token === generation)
        status.textContent = error.name === 'AbortError'
          ? 'Reading took too long. Select the file again.'
          : 'Choose a UTF-8 text file or a VERITAS preview up to 2 MiB with at most 1,000 excerpts.';
    }
  };
}

async function readSource(source, reader) {
  if (source.size > 2 * 1024 * 1024 || !source.size) throw Error();
  const raw = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(new DOMException('Reading stopped.', 'AbortError'));
    reader.readAsArrayBuffer(source);
  });
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)), (n) =>
    n.toString(16).padStart(2, '0')
  ).join('');
  const data = /\.json$/i.test(source.name)
    ? JSON.parse(text)
    : {
        format: 'veritas-extract-1',
        edition: sum,
        name: source.name,
        warnings: [],
        parts: textParts(text),
      };
  const valid = (x, max) =>
    typeof x === 'string' && !!x.trim() && x.length <= max && !x.includes('\0');
  if (
    data.format !== 'veritas-extract-1' ||
    !valid(data.name, 255) ||
    /[\\/\r\n]/.test(data.name) ||
    !/^[a-f0-9]{64}$/.test(data.edition) ||
    !Array.isArray(data.warnings) ||
    data.warnings.length > 1000 ||
    !data.warnings.every((w) => valid(w, 500)) ||
    !Array.isArray(data.parts) ||
    data.parts.length > 1000 ||
    !data.parts.every(
      (p) => valid(p.location, 200) && !/[\r\n]/.test(p.location) && valid(p.text, 160000)
    )
  )
    throw Error();

  return data;
}

function textParts(text) {
  const parts = [];
  let line = 0;
  for (const match of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    line++;
    const value = match[1].trim();
    if (!value) continue;
    if (parts.length >= 1000) throw Error();
    parts.push({ location: 'Line ' + line, text: value });
  }
  return parts;
}
