import {
  restoredEntries,
  approvedEdition,
  collections,
  curator,
  entries,
  currentTask,
  galleryError,
  guideCopy,
} from './collection.js';
import { renderChapters, fingerprint } from './clip-guide.js';
import { openRecordingStore } from './recording-store.js';
import { teamStore } from './team-recordings.js';

const stamp = (s) => new Date(s * 1000).toISOString().slice(11, 23);
export function captions(steps) {
  const sorted = [...steps].sort((a, b) => a.time - b.time);
  return (
    'WEBVTT\n\n' +
    sorted
      .map(
        (s, i) =>
          stamp(s.time) +
          ' --> ' +
          stamp(Math.min(s.time + 6, sorted[i + 1]?.time ?? 86399.999, 86399.999)) +
          '\n' +
          s.action
            .replace(/\s+/g, ' ')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;') +
          '\n\n'
      )
      .join('')
  );
}
function dataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error('Could not read this recording.'));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}
export function openGallery(project) {
  closeActions();
  show(
    'Project gallery',
    `<div class="library-form stack">
 <label class="field">Collection<select data-collection>${collections.map((c) => '<option>' + c + '</option>').join('')}</select></label>
 <div data-owner></div>
 <label class="field">Find by task, audience or title<input type="search" data-search></label>
 <div class="wrap" data-tools></div>
 <p role="status"></p><div class="stack" data-list></div></div>`
  );
  const screen = screens.at(-1);
  const root = screen.content;
  const find = (k) => root.querySelector(k);
  const list = find('[data-list]'),
    status = find('[role=status]'),
    pick = find('[data-collection]'),
    search = find('[data-search]'),
    controls = find('[data-owner]'),
    tools = find('[data-tools]');
  const workspace = session.workspace,
    actor = db.accounts[me].id,
    urls = new Set();
  let preview = false,
    storePromise,
    generation = 0;
  const live = () =>
    root.isConnected && workspace === session.workspace && actor === db.accounts[me]?.id;
  const allowed = (id) =>
    live() &&
    db.tasks.some((t) => t.id === id && t.p === project && taskLinks.visibleTask(db, t) && !t.bin);
  const own = () => live() && !cannotEditBoard() && curator(db, project, db.accounts, actor);
  function clean() {
    for (const video of list.querySelectorAll('video')) {
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    list.replaceChildren();
  }
  const observer = new MutationObserver(() => {
    if (!live()) {
      observer.disconnect();
      storePromise?.then(
        (store) => store.close(),
        () => {}
      );
      clean();
    }
  });
  observer.observe(document.body, { subtree: true, childList: true });
  function url(blob) {
    const u = URL.createObjectURL(blob);
    urls.add(u);
    return u;
  }
  function bind(button, fn) {
    button.onclick = async () => {
      button.disabled = true;
      status.textContent = '';
      try {
        await fn();
      } catch (e) {
        status.textContent = e.message;
      } finally {
        button.disabled = false;
      }
    };
  }
  async function check(revision) {
    const state = await api('state');
    if (
      !live() ||
      state.workspace !== workspace ||
      revision !== state.revision ||
      revision !== session.revision ||
      saving ||
      queued ||
      failed
    )
      throw Error('The board changed. Reopen the gallery to check the current edition.');
  }
  function update(change) {
    if (!own() || saving || failed || queued)
      throw Error('Check your access and board save status.');
    const event = { ...change, actor, at: Date.now() };
    const gallery = [...(db.gallery ?? []), event];
    const issue = galleryError(db, { ...db, gallery }, db.accounts, actor);
    if (issue) throw Error(issue);
    db.gallery = gallery;
    save(false, undefined, () => {
      if (live()) {
        draw();
        status.textContent = 'Collection saved.';
      }
    });
  }
  function draw() {
    const run = ++generation,
      revision = session.revision;
    clean();
    status.textContent = '';
    controls.replaceChildren();
    tools.replaceChildren();
    if (!live()) return;
    const collection = pick.value,
      items = entries(db, project, collection);
    const managing = own() && !preview;
    if (own()) {
      tools.innerHTML =
        '<button type="button" class="border">' +
        (preview ? 'Manage collection' : 'Preview as reader') +
        '</button>';
      bind(tools.firstChild, () => {
        preview = !preview;
        draw();
      });
    }
    if (managing) {
      const options = db.tasks.filter(
        (t) => t.p === project && approvedEdition(db, t, db.accounts) !== undefined
      );
      const history = (db.gallery ?? [])
        .filter((e) => e.project === project && e.collection === collection)
        .reverse();
      controls.innerHTML = `<details class="project-guide"><summary>Manage entries ${I('ChevronDown')}</summary><div class="stack">
 ${
   options.length
     ? `<label class="field">Approved work<select>${options.map((t) => `<option value="${t.id}">VK-${t.id} · ${esc(t.title)}</option>`).join('')}</select></label>
 <label class="field" hidden>Replace an entry<select data-replace><option value="">Keep existing entries</option>${[...items.values()].map(e=>`<option value="${db.gallery.indexOf(e)}">VK-${e.task} · ${esc(e.audience)}</option>`).join('')}</select></label>
 <label class="field">Audience<input maxlength="120"></label><p data-edition class="delivery-copy"></p>
 <div class="wrap"><button class="border" type="button"></button></div>`
     : '<p>Send a task with a guide to review. Approved work will appear here.</p>'
 }
 ${history.length ? `<h3>Collection history</h3><ol>${history.map((e) => `<li>VK-${e.task} · ${e.withdraw ? 'Withdrawn' : e.replaces!==undefined ? 'Replaced VK-'+db.gallery[e.replaces]?.task : 'Added'} · ${esc(e.audience)} · ${esc(new Date(e.at).toLocaleString())}</li>`).join('')}</ol>` : ''}</div></details>`;
      if (options.length) {
        const select = controls.querySelector('select'),
          replace = controls.querySelector('[data-replace]'),
          audience = controls.querySelector('input'),
          add = controls.querySelector('button');
        const selected = () => options.find((t) => t.id === Number(select.value));
        replace.onchange = () => {
          const previous = db.gallery?.[replace.value];
          audience.value = previous?.audience ?? '';
          add.textContent = previous ? 'Replace VK-' + previous.task : 'Add to collection';
        };
        select.onchange = () => {
          replace.value='';
          replace.parentElement.hidden = !items.size || items.has(selected().id);
          const task = selected();
          controls.querySelector('[data-edition]').textContent = task.output;
          audience.value = items.get(task.id)?.audience ?? '';
          add.textContent = items.has(task.id) ? 'Replace entry' : 'Add to collection';
        };
        select.onchange();
        bind(add, async () => {
          const task = selected(),
            edition = approvedEdition(db, task, db.accounts),
            name = audience.value.trim(),
            target = replace.value;
          if (!name) throw Error('Enter an audience.');
          await check(revision);
          const video = task.output.match(/\n\nRecording · ([0-9a-f]{64})$/)?.[1];
          if (video && run===generation) {
            const store = await (storePromise ??= session.personal
              ? openRecordingStore(workspace, allowed) : Promise.resolve(teamStore(workspace, allowed)));
            const ref = (await store.list(task.id)).find(r=>r.id===video);
            if(!ref?.guide || guideCopy(ref.guide)!==task.output || await fingerprint(await store.access(ref,'play'))!==video)
              throw Error('Check the recording and guide. The collection has not changed.');
            await check(revision);
          }
          if (run === generation && selected()===task && target===replace.value && name===audience.value.trim())
            update({
              ...(target!=='' ? {replaces:Number(target)} : {}),
              project,
              task: task.id,
              collection,
              edition,
              audience: name,
              withdraw: false,
            });
        });
      }
    }
    let verified;
    const rows = [];
    const restored = restoredEntries(db, project, collection);
    const warning = 'An earlier edition was restored. Check that the steps still apply.';
    for (const e of items.values()) {
      const task = currentTask(db, e, db.accounts);
      if (!task && !managing) continue;
      if (
        !('VK-' + e.task + ' ' + e.audience + ' ' + (task?.title ?? ''))
          .toLowerCase()
          .includes(search.value.trim().toLowerCase())
      )
        continue;
      const section = document.createElement('section');
      section.className = 'section stack';
      section.innerHTML = `<h2>VK-${e.task}${task ? ' · ' + esc(task.title) : ''}</h2><small>${esc(e.audience)}</small>`;
      list.append(section);
      if (managing) {
        const row = document.createElement('div');
        row.className = 'wrap';
        row.innerHTML = '<button type="button" class="border">Withdraw entry</button>';
        bind(row.firstChild, async () => {
          await check(revision);
          if (run === generation) {
            const {replaces,...entry}=e;
            update({ ...entry, withdraw: true });
          }
        });
        section.append(row);
      }
      const copy = document.createElement('p');
      copy.className = 'delivery-copy';
      section.append(copy);
      if (!task) {
        copy.textContent =
          'The work or review changed. Readers cannot see this entry. Review the new edition before replacing it.';
        continue;
      }
      const video = task.output.match(/\n\nRecording · ([0-9a-f]{64})$/)?.[1];
      if (restored.has(e)) {
        const notice = document.createElement('p');
        notice.textContent = warning;
        copy.before(notice);
      }
      const row = { task, e, video };
      rows.push(row);
      if (!video) {
        copy.textContent = task.output;
        continue;
      }
      section.hidden = !managing;
      copy.textContent = 'Checking recording…';
      async function recording(action) {
        if (action === 'play') await check(revision);
        else if (!action) await (verified ??= check(revision));
        if (!live() || run !== generation) throw Error('Check the current selection.');
        const store = await (storePromise ??= session.personal
          ? openRecordingStore(workspace, allowed)
          : Promise.resolve(teamStore(workspace, allowed)));
        const ref = (await store.list(e.task)).find((r) => r.id === video);
        if (!ref?.guide || guideCopy(ref.guide) !== task.output)
          throw Error('Recording or guide changed. Review this entry again.');
        if (!action) return ref.guide;
        const file = await store.access(ref, action);
        if ((await fingerprint(file)) !== video)
          throw Error('Recording does not match the approved edition.');
        if (action === 'play') await check(revision);
        return file;
      }
      row.recording = recording;
      recording()
        .then((guide) => {
          if (run !== generation || !live()) return;
          section.hidden = false;
          row.guide = guide;
          copy.remove();
          const player = document.createElement('video');
          player.controls = true;
          player.hidden = true;
          player.style.width = '100%';
          player.setAttribute('aria-label', guide.title);
          section.append(player);
          renderChapters(section, guide, async (time) => {
            try {
              const file = await recording('play');
              if (run !== generation || !live()) return;
              if (!player.src) {
                player.src = url(file);
                const track = document.createElement('track');
                track.kind = 'captions';
                track.label = 'English';
                track.srclang = 'en';
                track.default = true;
                track.src = url(new Blob([captions(guide.steps)], { type: 'text/vtt' }));
                player.append(track);
              }
              player.hidden = false;
              player.currentTime = time;
              await player.play();
              player.focus();
            } catch (err) {
              status.textContent = err.message;
            }
          });
        })
        .catch((err) => {
          if (managing) copy.textContent = err.message;
          else section.remove();
        });
    }
    if (!list.children.length) list.textContent = 'No matching entries.';
    if (preview && own() && rows.length) {
      const download = document.createElement('button');
      download.className = 'border';
      download.textContent = 'Export visible entries';
      tools.append(download);
      bind(download, async () => {
        await check(revision);
        let html =
          '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
          collection +
          '</title><style>body{font:1rem/1.5 system-ui;max-width:48rem;margin:auto;padding:1rem;overflow-wrap:anywhere}video{width:100%}p{white-space:pre-wrap}</style><h1>' +
          collection +
          '</h1>';
        let total = 0;
        for (const row of rows) {
          const { task, e } = row;
          if (!currentTask(db, e, db.accounts) || !own() || run !== generation)
            throw Error('Preview the collection again.');
          html +=
            '<h2>VK-' + task.id + ' · ' + esc(task.title) + '</h2><p>' + esc(e.audience) + '</p>';
          if (restored.has(e)) html += '<p>' + esc(warning) + '</p>';
          if (row.video) {
            if (!row.guide) throw Error('Check each recording before exporting.');
            const file = await row.recording('export');
            total += file.size;
            if (total > 32 * 1048576)
              throw Error('Choose fewer recordings. Each export can include up to 32 MB of video.');
            html +=
              '<video controls src="' +
              (await dataURL(file)) +
              '"><track default kind="captions" srclang="en" label="English" src="' +
              (await dataURL(new Blob([captions(row.guide.steps)], { type: 'text/vtt' }))) +
              '"></video>';
          }
          html += '<p>' + esc(task.output.replace(/\n\nRecording · [0-9a-f]{64}$/, '')) + '</p>';
        }
        await check(revision);
        if (!own() || run !== generation) throw Error('Preview the collection again.');
        const a = document.createElement('a');
        a.href = url(new Blob([html + '</html>'], { type: 'text/html' }));
        a.download = collection + '.html';
        a.click();
      });
    }
  }
  // Screen editors hold their own draft while the board refreshes. Never keep
  // playing an edition that has lost its approval or left this collection.
  screen.onBoardChange = (board, accounts) => {
    if (!live() || !board) return;
    const current = entries(board, project, pick.value);
    const changed = [...entries(db, project, pick.value).values()].some((e) => {
      const updated = current.get(e.task);
      return (
        currentTask(db, e, db.accounts) &&
        (!updated || updated.edition !== e.edition || !currentTask(board, e, accounts))
      );
    });
    if (!changed) return;
    delete screen.onBoardChange;
    ++generation;
    clean();
    tools.replaceChildren();
    controls.replaceChildren();
    pick.disabled = search.disabled = true;
    status.textContent = 'This collection changed. Reopen the gallery to see approved entries.';
  };
  pick.onchange = draw;
  search.oninput = draw;
  draw();
}
