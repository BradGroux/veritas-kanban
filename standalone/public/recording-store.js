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
  async function save(task, blob, signal) {
    check(task, 'link');
    if (!(blob instanceof Blob) || !blob.size || !/^video\/(webm|mp4)$/.test(blob.type))
      throw Error('Choose a video.');
    signal?.throwIfAborted();
    const available = await capacity();
    const bytes = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const id = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    check(task, 'link');
    signal?.throwIfAborted();
    const ref = { v: 1, id, task, boardId };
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
        if (!req.result) {
          if (available < blob.size) {
            full = true;
            tx.abort();
            return;
          }
          clips.add(blob, key);
        }
        uses.put(ref, [boardId, task, id]);
        done(ref);
      };
    }).catch((error) => {
      if (full || error.name === 'QuotaExceededError') throw Error('Free up storage and retry.');
      throw error;
    });
  }
  function list(task) {
    check(task, 'list');
    return run('readonly', (_, uses, done) => {
      const r = uses.index('byTask').getAll([boardId, task]);
      r.onsuccess = () => done(r.result);
    });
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
    const value = await run(action === 'unlink' ? 'readwrite' : 'readonly', (clips, uses, done) => {
      const key = [boardId, task, id],
        clip = [boardId, id];
      const link = uses.getKey(key);
      link.onsuccess = () => {
        if (!link.result) return;
        if (action === 'unlink') {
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
    });
    if (!value) throw Error('Recording unavailable.');
    if (action !== 'unlink') check(task, action);
    return value;
  }
  return { capacity, save, access, list, close: () => db.close() };
}
