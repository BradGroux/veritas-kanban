import { clipGuide, fingerprint } from './clip-guide.js';
// Personal board only. No upload and no board mutation.
export async function openRecordingStore(boardId, allowed) {
  if (!boardId || typeof allowed !== 'function') throw Error('Choose a personal board.');
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('veritas-recordings-v1', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('clips');
      const uses = req.result.createObjectStore('uses');
      uses.createIndex('byClip', ['boardId', 'id']);
      uses.createIndex('byTask', ['boardId', 'task']);
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  db.onversionchange = () => db.close();
  function check(task, action) {
    if (!Number.isSafeInteger(task) || task < 0 || allowed(task, action) !== true)
      throw Error('Task unavailable.');
  }
  function run(mode, perform) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['clips', 'uses'], mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || Error('Recording change canceled.'));
      try {
        perform(
          tx.objectStore('clips'),
          tx.objectStore('uses'),
          (v) => {
            result = v;
          },
          tx
        );
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }
  async function capacity() {
    const { quota, usage } = await navigator.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage))
      throw Error('Storage estimate unavailable.');
    return Math.max(0, quota - usage);
  }
  async function save(task, blob, signal, guide) {
    check(task, 'link');
    if (!(blob instanceof Blob) || !blob.size || !/^video\/(webm|mp4)$/.test(blob.type))
      throw Error('Choose a video.');
    signal?.throwIfAborted();
    const available = await capacity();
    const id = await fingerprint(blob);
    check(task, 'link');
    signal?.throwIfAborted();
    const ref = {
      v: 1,
      id,
      task,
      boardId,
      ...(guide !== undefined ? { guide: clipGuide(guide, id) } : {}),
    };
    let full = false;
    return run('readwrite', (clips, uses, done, tx) => {
      const cancel = () => tx.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const clean = () => signal?.removeEventListener('abort', cancel);
      tx.addEventListener('complete', clean);
      tx.addEventListener('abort', clean);
      const key = [boardId, id];
      const req = clips.getKey(key);
      req.onsuccess = () => {
        if (allowed(task, 'link') !== true) return tx.abort();
        if (!req.result) {
          if (available < blob.size) {
            full = true;
            tx.abort();
            return;
          }
          clips.add(blob, key);
        }
        const link = uses.get([boardId, task, id]);
        link.onsuccess = () => {
          if (allowed(task, 'link') !== true) return tx.abort();
          const prior = link.result;
          if (
            prior?.guide &&
            ref.guide &&
            JSON.stringify(prior.guide) !== JSON.stringify(ref.guide)
          )
            return tx.abort();
          const next = prior?.guide ? prior : ref;
          uses.put(next, [boardId, task, id]);
          done(next);
        };
      };
    }).catch((error) => {
      if (full || error.name === 'QuotaExceededError') throw Error('Free up storage and retry.');
      throw error;
    });
  }
  async function link(ref, task, start) {
    check(task, 'link');
    check(ref.task, 'seek');
    if (ref.boardId !== boardId) throw Error('Choose a recording from this board.');
    const result = await run('readwrite', (_, uses, done, tx) => {
      const from = uses.get([boardId, ref.task, ref.id]);
      from.onsuccess = () => {
        if (!from.result) return;
        const guide = from.result.guide;
        if (start !== undefined && !guide?.steps.some((s) => s.time === start)) return;
        const next = { ...from.result, task };
        if (guide) next.guide = clipGuide({ ...guide, start }, ref.id);
        const key = [boardId, task, ref.id];
        const target = uses.get(key);
        target.onsuccess = () => {
          if (!allowed(task, 'link') || !allowed(ref.task, 'seek')) return tx.abort();
          if (target.result && JSON.stringify(target.result.guide) !== JSON.stringify(next.guide))
            return;
          if (!target.result) uses.add(next, key);
          done(next);
        };
      };
    });
    if (!result) throw Error('Check recording access, chapter and existing links.');
    return result;
  }
  async function list(task) {
    check(task, 'list');
    const result = await run('readonly', (_, uses, done) => {
      const r = uses.index('byTask').getAll([boardId, task]);
      r.onsuccess = () => done(r.result);
    });
    check(task, 'list');
    return result;
  }
  async function access(ref, action = 'play') {
    if (
      ref?.v !== 1 ||
      ref.boardId !== boardId ||
      !['play', 'seek', 'thumbnail', 'export', 'unlink'].includes(action)
    )
      throw Error('Unknown recording.');
    const { id, task } = ref;
    check(task, action);
    const value = await run(
      action === 'unlink' ? 'readwrite' : 'readonly',
      (clips, uses, done, tx) => {
        const key = [boardId, task, id],
          clip = [boardId, id];
        const link = uses.getKey(key);
        link.onsuccess = () => {
          if (!link.result) return;
          if (action === 'unlink') {
            if (allowed(task, action) !== true) return tx.abort();
            uses.delete(key);
            const count = uses.index('byClip').count(clip);
            count.onsuccess = () => {
              if (!count.result) clips.delete(clip);
              done(true);
            };
          } else {
            const read = clips.get(clip);
            read.onsuccess = () => done(read.result);
          }
        };
      }
    );
    if (!value) throw Error('Recording unavailable.');
    if (action !== 'unlink') check(task, action);
    return value;
  }
  async function backup(tasks) {
    const entries = new Map();
    const selected = new Set(tasks);
    for (const task of selected) check(task, 'export');
    await run('readonly', (clips, uses, done, tx) => {
      const request = uses.getAll(IDBKeyRange.bound([boardId], [boardId, []]));
      request.onsuccess = () => {
        for (const ref of request.result) {
          if (!selected.has(ref.task)) continue;
          if (!entries.has(ref.id)) {
            const entry = { tasks: [], guides: {} };
            entries.set(ref.id, entry);
            const clip = clips.get([boardId, ref.id]);
            clip.onsuccess = () => {
              if (!clip.result) return tx.abort();
              entry.blob = clip.result;
            };
          }
          const entry = entries.get(ref.id);
          entry.tasks.push(ref.task);
          if (ref.guide) entry.guides[ref.task] = ref.guide;
        }
      };
    });
    for (const [id, entry] of entries)
      if ((await fingerprint(entry.blob)) !== id) throw Error('A recording is damaged.');
    const files = Array.from(entries, ([id, { blob, tasks, guides }]) => ({
      id,
      tasks,
      guides,
      size: blob.size,
      type: blob.type,
    }));
    for (const file of files) for (const task of file.tasks) check(task, 'export');
    const index = new TextEncoder().encode(JSON.stringify({ version: 1, boardId, files }));
    if (index.length > 1048576) throw Error('Select fewer tasks.');
    const header = new DataView(new ArrayBuffer(4));
    header.setUint32(0, index.length);
    return new Blob([header, index, ...Array.from(entries.values(), (e) => e.blob)], {
      type: 'application/octet-stream',
    });
  }
  async function restore(bundle, signal, { source = boardId, verifyOnly = false } = {}) {
    const invalid = () => {
      throw Error('Invalid recording backup for this board.');
    };
    if (!(bundle instanceof Blob) || bundle.size < 5) invalid();
    const size = new DataView(await bundle.slice(0, 4).arrayBuffer()).getUint32(0);
    let offset = 4 + size;
    if (size > 1048576 || offset > bundle.size) invalid();
    const index = JSON.parse(await bundle.slice(4, offset).text());
    if (index?.version !== 1 || index.boardId !== source || !Array.isArray(index.files)) invalid();
    const files = new Map();
    for (const file of index.files) {
      signal?.throwIfAborted();
      if (
        !file ||
        typeof file.id !== 'string' ||
        files.has(file.id) ||
        !Array.isArray(file.tasks) ||
        !file.tasks.length ||
        new Set(file.tasks).size !== file.tasks.length ||
        !Number.isSafeInteger(file.size) ||
        file.size < 1 ||
        offset + file.size > bundle.size ||
        !['video/webm', 'video/mp4'].includes(file.type)
      )
        invalid();
      for (const task of file.tasks) {
        check(task, 'link');
        if (file.guides?.[task]) file.guides[task] = clipGuide(file.guides[task], file.id);
      }
      const blob = bundle.slice(offset, offset + file.size, file.type);
      if ((await fingerprint(blob)) !== file.id) invalid();
      files.set(file.id, blob);
      offset += file.size;
    }
    if (offset !== bundle.size) invalid();
    if (verifyOnly) return files.size;
    signal?.throwIfAborted();
    return run('readwrite', (clips, uses, done, tx) => {
      const cancel = () => tx.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const clean = () => signal?.removeEventListener('abort', cancel);
      tx.addEventListener('complete', clean);
      tx.addEventListener('abort', clean);
      for (const { id, tasks, guides } of index.files) {
        const key = [boardId, id];
        const existing = clips.getKey(key);
        existing.onsuccess = () => {
          if (tasks.some((task) => allowed(task, 'link') !== true)) return tx.abort();
          if (!existing.result) clips.add(files.get(id), key);
          for (const task of tasks) {
            const read = uses.get([boardId, task, id]);
            read.onsuccess = () => {
              if (allowed(task, 'link') !== true) return tx.abort();
              if (!read.result)
                uses.put(
                  { v: 1, id, task, boardId, ...(guides?.[task] ? { guide: guides[task] } : {}) },
                  [boardId, task, id]
                );
            };
          }
        };
      }
      done(files.size);
    });
  }
  return { backup, restore, capacity, save, access, link, list, close: () => db.close() };
}
