// Local snapshots only. No persistence, remote requests or code execution.
const projectInventory = (() => {
  // Persistence can reorder object keys. Keep array order and source file bytes intact.
  function snapshotText(data) {
    return JSON.stringify(data, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key,value[key]]))
        : value
    );
  }
  async function digest(bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  // Keep line numbers intact when excluding examples from live instructions.
  function sourceLines(name, text) {
    const lines = text.split(/\r?\n/);
    if (!/\.mdx?$/i.test(name)) return lines;
    let fence;
    return lines.map((line) => {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (
          match &&
          match[1][0] === fence[0] &&
          match[1].length >= fence.length &&
          !match[2].trim()
        )
          fence = null;
        return '';
      }
      if (!match || (match[1][0] === '`' && match[2].includes('`'))) return line;
      fence = match[1];
      return '';
    });
  }
  // Resolve references at the line of use, including forward definitions.
  function markdownLinks(lines) {
    const definitions = new Map();
    const key = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
    const definition = /^ {0,3}\[([^\[\]]{1,999})\]:\s*(?:<([^<>]+)>|(\S+))(?:\s+.*)?$/;
    for (const line of lines) {
      const match = definition.exec(line);
      if (!match) continue;
      const id = key(match[1]);
      const path = match[2] || match[3];
      if (!definitions.has(id)) definitions.set(id, path);
      else if (definitions.get(id) !== path) definitions.set(id, null);
    }
    return function* links(line) {
      if (definition.test(line)) return;
      const text = line.replace(/`[^`]*`/g, '');
      const label = /\[([^\[\]]{0,999})\]/g;
      let match;
      while ((match = label.exec(text))) {
        const at = label.lastIndex;
        if (text[at] === '(') {
          let depth = 1, angle = false, quote = '', end = at + 1;
          for (; end < text.length; end++) {
            const char = text[end];
            if (char === '\\') { end++; continue; }
            if (quote) { if (char === quote) quote = ''; continue; }
            if (angle) { if (char === '>') angle = false; continue; }
            if (char === '<') angle = true;
            else if ((char === '"' || char === "'") && /\s/.test(text[end-1])) quote = char;
            else if (char === '(') depth++;
            else if (char === ')' && !--depth) break;
          }
          const value = text.slice(at + 1, end).trim();
          const path = /^(?:<([^<>]+)>|(\S+?))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?$/.exec(value);
          yield !depth && path ? (path[1] || path[2]).replace(/\\([()])/g, '$1') : null;
          label.lastIndex = end + 1;
        } else if (text[at] === '[') {
          const end = text.indexOf(']', at + 1);
          if (end < 0) { yield null; break; }
          yield definitions.get(key(text.slice(at + 1, end) || match[1]));
          label.lastIndex = end + 1;
        } else if (definitions.has(key(match[1]))) yield definitions.get(key(match[1]));
      }
    };
  }
  function declarations(name, text, lines = sourceLines(name, text)) {
    if (/(^|\/)package\.json$/i.test(name)) {
      const manifest = JSON.parse(text);
      return [
        ...['main', 'module', 'types']
          .filter((k) => typeof manifest[k] === 'string')
          .map((k) => 'Entry point · ' + manifest[k]),
        ...(typeof manifest.exports === 'string'
          ? [manifest.exports]
          : Object.keys(manifest.exports || {})
        ).map((k) => 'Interface · ' + k),
        ...Object.keys(manifest.scripts || {})
          .filter((k) => /^[a-zA-Z0-9:_-]+$/.test(k))
          .map((k) => 'Command · npm run ' + k),
        ...(typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin || {}))
          .filter((path) => typeof path === 'string')
          .map((path) => 'Entry point · ' + path),
        ...Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }).map((k) => 'Dependency · ' + k),
      ].map((label) => ({ label, anchor: 'manifest / ' + label }));
    }
    const labels = [
      [/^\s*Origin\s*[:·]\s*(.+)/i,'Origin'],
      [/^\s*Evidence date\s*[:·]\s*(.+)/i,'Evidence date'],
      [/^\s*(?:[-*]\s*)?Review by\s*[:·]\s*(.+)/i, 'Review by'],
      [/^\s*(?:[-*]\s*)?Claim\s*[:·]\s*(.+)/i, 'Claim'],
      [/^\s*(?:[-*]\s*)?(?:Rule|Policy|Standard)\s*[:·]\s*(.+)/i, 'Rule'],
      [/^\s*(?:[-*]\s*)?Decision\s*[:·]\s*(.+)/i, 'Decision'],
      [/^\s*(?:[-*]\s*)?(?:Handoff|Next owner)\s*[:·]\s*(.+)/i, 'Handoff'],
      [/^\s*(?:[-*]\s*)?Approved term\s*[:·]\s*(.+)/i, 'Approved term'],
      [/^\s*(?:[-*]\s*)?Owner\s*[:·]\s*(.+)/i, 'Owner'],
      [/^\s*[-*]\s+\[[ xX]\]\s+(.+)/, 'Check'],
      [/^Configuration\s*[:·]\s*([A-Za-z_][A-Za-z_0-9]*)/i, 'Configuration'],
      [/^\d+\.\s+(.+)/, 'Step'],
      [/^#{1,6}\s+(.+)/, 'Heading'],
    ];
    const javascript = /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(name);
    const sql = /\.sql$/i.test(name);
    const codeLabels = [
      [/^export\s+(?:const|let|var)\s+([\w$]+)/, 'Interface'],
      [
        /^(?:export )?(?:default )?(?:async )?(?:function|class|interface|type)\s+([\w$]+)/,
        'Declaration',
      ],
      [/^import\s+['"]([^'"]+)['"]/, 'Module'],
      [/^(?:const|let|var)\s+.+?=\s*require\(['"]([^'"]+)['"]\)/, 'Module'],
      [/^(?:router|app)\.route\(['"]([^'"]+)['"]\)/, 'Route'],
      [/^import .*?from ['"]([^'"]+)['"]/, 'Module'],
      [/^(?:app|router)\.(?:get|put|post|patch|delete)\(['"]([^'"]+)['"]/i, 'Route'],
    ];
    return lines.flatMap((line, i) => {
      const instruction =
        /^(Setup|Step|Exception|Proof|Failure|Recovery|Rollback|Progress|Check|Command)\s*[:·]\s*(.+)$/i.exec(
          line.trim()
        );
      if (!javascript && !sql && instruction) {
        const kind = instruction[1][0].toUpperCase() + instruction[1].slice(1).toLowerCase();
        if (kind === 'Command' && !/^(npm|pnpm|yarn|node) [a-zA-Z0-9: ._/-]+$/.test(instruction[2]))
          return [];
        return [{ label: kind + ' · ' + instruction[2].trim(), anchor: 'L' + (i + 1) }];
      }
      if (javascript) {
        const reexport = /^export\s+(?:type\s+)?\*(?:\s+as\s+([\w$]+))?\s+from\s+['"]([^'"]+)['"]/.exec(line.trim());
        if (reexport) {
          const names = ['Module · ' + reexport[2]];
          if (reexport[1]) names.unshift('Interface · ' + reexport[1]);
          return names.map(label => ({ label, anchor: 'L' + (i + 1) }));
        }
        const named = /^export\s*(?:type\s+)?\{([^}]+)\}(?:\s+from\s+['"]([^'"]+)['"])?/.exec(line.trim());
        if (named) {
          const exports = named[1].split(',').map(part => part.trim().replace(/^type\s+(?!as\b)/,'').split(/\s+as\s+/).at(-1))
            .filter(key => /^[\w$]+$/.test(key)).map(key => 'Interface · ' + key);
          if (named[2]) exports.push('Module · ' + named[2]);
          return exports.map(label => ({label, anchor: 'L' + (i + 1)}));
        }
        const exposed =
          /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type)\s+([\w$]+)/.exec(
            line.trim()
          );
        if (exposed)
          return ['Declaration', 'Interface'].map((kind) => ({
            label: kind + ' · ' + exposed[1],
            anchor: 'L' + (i + 1),
          }));
      }
      if (sql) {
        line = line.split('--')[0];
        const refs = [...line.matchAll(/\bREFERENCES\s+([\w.]+)/gi)];
        if (refs.length)
          return refs.map((m) => ({ label: 'Related table · ' + m[1], anchor: 'L' + (i + 1) }));
      }
      for (const [regex, kind] of javascript ? codeLabels : sql ? [] : labels) {
        const m = line.trim().match(regex);
        if (m) return [{ label: kind + ' · ' + m[1].slice(0, 200), anchor: 'L' + (i + 1) }];
      }
      return [];
    });
  }
  // Walk only the selected folder. Keep denied names and OS error text out of reports.
  async function* walk(folder, current, prefix = '') {
    try {
      for await (const handle of folder.values()) {
        if (!current()) return;
        if (handle.kind === 'directory')
          yield* walk(handle, current, prefix + handle.name + '/');
        else {
          try {
            const file = await handle.getFile();
            yield { name:prefix + handle.name, size:file.size, arrayBuffer:()=>file.arrayBuffer() };
          } catch {
            yield null;
          }
        }
      }
    } catch {
      yield { folderGap:true };
    }
  }
  async function inspect(records, files, current = () => true) {
    const rows = [];
    for (const record of records) {
      const bytes = new TextEncoder().encode(snapshotText(record));
      const hash = await digest(bytes);
      rows.push({ ...record, hash });
    }
    for await (const file of files) {
      if (!current()) return [];
      if (file?.folderGap) {
        rows.push({gap:'Folder check incomplete. Restore read access and choose the folder again.'});
        continue;
      }
      try {
        const name = file.webkitRelativePath || file.name;
        if (
          !/\.(md|mdx|txt|[cm]?[jt]s|jsx|tsx|sql)$|(^|\/)package\.json$/i.test(name) ||
          file.size > 2_000_000
        )
          throw Error();
        const bytes = await file.arrayBuffer();
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const lines = sourceLines(name, text);
        const facts = declarations(name, text, lines);
        if (/\.mdx?$/i.test(name)) {
          const links = markdownLinks(lines);
          lines.forEach((line, i) => {
            const reference = /^\s*(Project map|Decision index|Evidence|Source)\s*:\s*(.*)$/i.exec(
              line
            );
            if (reference) {
              const [, kind, value] = reference;
              const expected = value.match(/\bsha-256\s+([a-f0-9]{64})\b/i)?.[1].toLowerCase();
              facts.push({
                label: kind + ' · ' + value.slice(0, 200),
                anchor: 'L' + (i + 1),
                reference: kind,
                ...(expected ? { expected } : {}),
              });
            }
            for (const path of links(line)) {
              let link, fragment;
              try {
                if (!path) throw Error();
                link = decodeURIComponent(path.split(/[?#]/)[0]);
                fragment = decodeURIComponent(path.split('#')[1] || '');
              } catch {
                facts.push({ label: 'Unreadable link', invalidLink: true, anchor: 'L' + (i + 1) });
                continue;
              }
              if (link.startsWith('/') || link.includes(':')) {
                facts.push({ label: 'Outside reference', external: true, anchor: 'L' + (i + 1) });
                continue;
              }
              if (!link && !fragment) continue;
              const base = name.split('/').slice(0, -1);
              for (const part of link.split('/')) {
                if (part === '..') {
                  if (!base.length) {
                    base.push('..');
                    break;
                  }
                  base.pop();
                } else if (part && part !== '.') base.push(part);
              }
              facts.push({
                label: 'Local reference · ' + (link || name),
                fragment,
                anchor: 'L' + (i + 1),
                target: link ? base.join('/') : name,
              });
            }
          });
        }
        rows.push({
          name,
          location: name,
          owner: facts.find((f) => f.label.startsWith('Owner · '))?.label.slice(8) || 'Unknown',
          hash: await digest(bytes),
          locationId: await digest(new TextEncoder().encode(name)),
          facts,
          retired: /(^|[._/ -])(retired|archive|archived)([._/ -]|$)/i.test(name),
          gap: facts.length ? '' : 'No recognized declarations. Check the source.',
        });
      } catch {
        rows.push({
          gap: 'A selected file could not be read. Choose a supported text file up to 2 MB.',
        });
      }
    }
    const groups = new Map();
    const selectedPaths = new Set(rows.filter((r) => r.hash && !r.retired).map((r) => r.location));
    for (const row of rows) {
      if (!row.hash || row.retired) continue;
      for (const fact of row.facts) {
        if (fact.target && !selectedPaths.has(fact.target))
          row.gap = 'A linked source is missing from this selection or retired.';
      }
    }
    for (const row of rows) {
      if (row.retired || !row.name) continue;
      const key = row.location.toLowerCase();
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(row.hash);
    }
    for (const row of rows)
      if (!row.retired && row.name && groups.get(row.location.toLowerCase()).size > 1)
        row.conflict = true;
    const terms = new Map();
    for (const row of rows) {
      if (!row.hash || row.retired) continue;
      for (const fact of row.facts) {
        const match = /^Approved term · (.+?)\s*=\s*(.+)$/i.exec(fact.label);
        if (!match) continue;
        const term = match[1].trim().toLowerCase();
        if (!terms.has(term)) terms.set(term, { rows: new Set(), definitions: new Set() });
        const group = terms.get(term);
        group.rows.add(row);
        group.definitions.add(match[2].trim());
      }
    }
    for (const group of terms.values())
      if (group.definitions.size > 1) for (const row of group.rows) row.conflict = true;
    return rows;
  }
  function sources() {
    const person = (i) => db.people[i] || 'Unassigned';
    const list = [];
    for (const t of db.tasks.filter(
      (t) => taskLinks.visibleTask(db, t) && (page === 'library' || t.p === p)
    )) {
      list.push({
        name: [t.title, taskLinks.issueLabel(t)].filter(Boolean).join(' · '),
        owner: person(t.owner),
        location: db.projects[t.p] + ' / VK-' + t.id,
        facts: [
          ...(t.handoff ? [{ label: 'Handoff · ' + t.handoff, anchor: 'handoff' }] : []),
          ...declarations('task.md', t.desc || '').map((f) => ({
            ...f,
            anchor: 'description/' + f.anchor,
          })),
          { label: 'Progress · ' + stages[t.s], anchor: 'status' },
          { label: 'Review · ' + person(t.reviewer), anchor: 'reviewer' },
          ...(t.checks || []).map((c, i) => ({
            label: 'Check · ' + (c.title || c[0] || 'Untitled'),
            anchor: 'checks/' + i,
          })),
          ...(db.workNotes || [])
            .filter((n) => n.task === t.id && n.kind === 'decision')
            .map((n) => ({
              label: 'Decision · ' + n.body,
              anchor: 'decision/' + n.id,
            })),
          ...(t.events || []).map((e, i) => ({
            label: (e[3] === 'decision' ? 'Decision' : 'History') + ' · ' + e[1],
            anchor: 'events/' + i,
          })),
        ],
        edition: t,
      });
    }
    procedures().forEach((s, i) =>
      list.push({
        name: s.name,
        owner: person(s.owner),
        location: 'Library / SOP ' + (i + 1),
        edition: s,
        retired: !!s.retired,
        facts: [
          { label: s.purpose, anchor: 'purpose' },
          ...s.steps.flatMap((label, i) => [
            { label: 'Step · ' + label, anchor: 'steps/' + i },
            ...declarations('step.md',label).filter(f=>/^(Approved term|Owner|Rule|Handoff|Check|Exception|Proof|Failure|Recovery|Decision|Claim|Review by) · /.test(f.label))
              .map(f=>({...f,anchor:'steps/'+i+'/'+f.anchor}))
          ]),
        ],
      })
    );
    for (const r of resourcesOf('Reference'))
      list.push({
        name: r.name,
        location: 'Library / Reference ' + r.id,
        owner: person(r.owner),
        edition: r,
        facts: [
          { label: r.summary || 'No summary', anchor: 'summary' },
          ...declarations('reference.md', r.body || '').map((f) => ({
            ...f,
            anchor: 'body/' + f.anchor,
          })),
        ],
      });
    return list;
  }
  function open(checkOnly = false) {
    const records = structuredClone(sources());
    show(
      checkOnly ? 'Check documentation' : 'Document this project',
      `
      <div class="library-form"><label class="field" ${checkOnly ? 'hidden' : ''}>Who will use the guide?<input name="audience" value="${checkOnly ? 'Project owners' : ''}" required placeholder="For example, a new project manager"></label>
      <section class="resource-links" data-workspace-sources><h2>Workspace sources</h2>
      ${records.map((r, i) => `<label class="check"><input type="checkbox" value="${i}"><span>${esc(r.name)} · ${esc(r.location)}${r.retired ? ' · Retired' : ''}</span></label>`).join('')}
      </section>
      <section class="stack resource-links"><h2>Local sources</h2>
      <p class="muted">Select guides, JavaScript, TypeScript, SQL or package.json files up to 2 MB each. Files stay on this device.</p>
      <label class="field">Choose files<input type="file" multiple></label>
      ${typeof window.showDirectoryPicker === 'function'
        ? '<div class="wrap"><button class="border" type="button" data-folder>Choose a folder</button><button type="button" data-clear-folder hidden>Remove folder</button></div><small role="status" data-folder-status></small>'
        : '<label class="field">Choose a folder<input type="file" webkitdirectory multiple></label><small>Only files returned by this browser can be checked. Verify the folder contents separately.</small>'}</section>
      <div class="wrap">${btn('inspectSources', 'Review sources', '', 'primary')}${btn('close', 'Cancel')}</div>
      ${checkOnly || cannotEditBoard() ? '' : '<div class="wrap">' + btn('inventorySkill', 'Create reusable skill', 'FileText', 'border') + '</div>'}
      <section aria-live="polite" class="stack resource-links" data-inventory></section></div>`
    );
    const el = screens.at(-1).content;
    const result = el.querySelector('[data-inventory]');
    const button = el.querySelector('[data-a=inspectSources]');
    button.removeAttribute('data-a');
    let revision = 0, folder;
    const picker = el.querySelector('[data-folder]');
    if (picker) {
      const clear = el.querySelector('[data-clear-folder]');
      const notice = el.querySelector('[data-folder-status]');
      const select = value => {
        folder = value;
        clear.hidden = !value;
        notice.textContent = value?.name || '';
        picker.dispatchEvent(new Event('input',{bubbles:true}));
      };
      clear.onclick = () => select(null);
      picker.onclick = async () => {
        const turn = revision;
        try {
          const handle = await window.showDirectoryPicker({mode:'read'});
          if (turn === revision && picker.isConnected) select(handle);
        } catch (error) {
          if (turn === revision && error.name !== 'AbortError') {
            select(null);
            notice.textContent = 'Could not open the folder. Check access or choose individual files.';
          }
        }
      };
    }
    {
      const screen=screens.at(-1);
      const keys=['tasks','resources','sops','workNotes','projects'];
      const snapshot=board=>snapshotText(keys.map(k=>board[k]));
      const original=snapshot(db);
      const {id, role}=db.accounts[me];
      const names=JSON.stringify(db.accounts.map(a=>[a.id,a.name]));
      screen.onBoardChange=(board,accounts)=>{
        const retained=accounts[me]?.id===id && accounts[me]?.role===role;
        const form=el.querySelector('.library-form');
        if(retained && (form.dataset.stale ||
          (snapshot(board)===original && JSON.stringify(accounts.map(a=>[a.id,a.name]))===names)))return;
        revision++;
        folder = null;
        records.length=0;
        const notice=document.createElement('p');
        notice.setAttribute('role','status');
        const close=document.createElement('div');
        close.className='wrap';
        close.innerHTML=btn('close','Close');
        const draft=retained && form.querySelector('[data-draft]');
        const save=draft && draft.querySelector('[data-private-copy]');
        if(save){
          form.dataset.stale='true';
          notice.textContent='Workspace sources changed. Download your private draft, then compare it with the current sources before sharing.';
          close.prepend(save);
          form.replaceChildren(notice,close);
        }else{
          notice.textContent='Workspace sources changed. Close this view and select the current sources again.';
          form.replaceChildren(notice,close);
          delete screen.onBoardChange;
        }
      };
    }
    el.oninput = (event) => {
      if (result.contains(event.target)) return;
      revision++;
      result.replaceChildren();
    };
    button.onclick = async () => {
      const audience = el.querySelector('[name=audience]');
      audience.setCustomValidity(audience.value.trim() ? '' : 'Enter a reader.');
      if (!audience.reportValidity()) return;
      const selected = Array.from(
        el.querySelectorAll('[data-workspace-sources] input:checked'),
        (node) => records[node.value]
      );
      const files = Array.from(
        [...el.querySelectorAll('[type=file]')].filter((el) => !result.contains(el))
      ).flatMap((input) => Array.from(input.files));
      if (!selected.length && !files.length && !folder) {
        result.textContent = 'Choose at least one source.';
        return;
      }
      const turn = ++revision;
      button.disabled = true;
      try {
        const current = () => turn === revision && result.isConnected;
        const handle = folder;
        async function* selection() {
          yield* files;
          if (handle && current()) yield* walk(handle, current);
        }
        const rows = await inspect(selected, selection(), current);
        if (current() && !rows.length) {
          result.textContent = 'No files found. Choose a folder with project material.';
          return;
        }
        if (turn !== revision) return;
        result.innerHTML =
          '<h2>Sources for ' +
          esc(audience.value.trim()) +
          '</h2>' +
          rows
            .map((r) =>
              !r.hash
                ? `<p>${esc(r.gap)}</p>`
                : `<details class="project-guide"><summary>${esc(r.name)}${r.retired ? ' · Retired' : ''}${r.conflict ? ' · Compare editions' : ''}${r.gap ? ' · Needs review' : ''} ${I('ChevronDown')}</summary>
          <p>${esc(r.location)} · ${esc(r.owner)}${r.edition?.version ? ' · Version ' + esc(r.edition.version) : ''}</p>
          ${r.gap ? `<p>${esc(r.gap)}</p>` : ''}
          <ul>${r.facts
            .map(
              (
                f
              ) => `<li><details class="project-guide" data-source-fact><summary>${esc(f.label)} ${I('ChevronDown')}</summary>
          <small>${esc(r.location)} · ${esc(/^L[0-9]+$/.test(f.anchor) ? 'Line ' + f.anchor.slice(1) : f.anchor)}</small>
          <p><small>SHA-256 · ${r.hash}</small></p></details></li>`
            )
            .join('')}</ul>
          <details class="project-guide"><summary>Source details ${I('ChevronDown')}</summary><small>SHA-256 · ${r.hash}</small></details></details>`
            )
            .join('');
        if (turn === revision) await guideDraft.showCoverage(result, rows, digest, () => turn === revision && result.isConnected);
        if(checkOnly && turn===revision){
          const {offerComparison}=await import('./source-comparison.js');
          if(turn===revision)offerComparison(result,rows);
        }
        if (!checkOnly && turn === revision)
          guideDraft.offerDraft(result, rows, audience.value.trim());
      } catch {
        if (turn === revision) result.textContent = 'Could not read the selection. Try again.';
      } finally {
        button.disabled = false;
      }
    };
  }
  function skill() {
    openResource('editSkill', '', {
      name: 'mapping-project-documentation',
      summary: 'Use this skill to find current project guides before drafting instructions.',
      body: 'Ask who needs the guide and which sources you may read. In Document this project, select only those sources. Review the inventory. Cite each filename or workspace record, edition and line or step. Flag competing versions and missing references. Keep retired material separate. Do not change files or contact outside services.',
      examples:
        'For a launch, find the pricing procedure and name who checks the rates before approval.',
      tests:
        'Two current guides disagree. Show both sources and ask the owner to resolve the difference. A retired guide cannot establish current policy.',
    });
  }
  return { inspect, open, skill };
})();
