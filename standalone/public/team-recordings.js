import { clipGuide, fingerprint } from './clip-guide.js';

// Bind the open sheet to the account and workspace that opened it.
export function teamStore(workspace, allowed) {
  const actor = session.accounts[me].id;
  let available = 0,
    closed = false;
  function check(task, action) {
    if (closed || !allowed(task, action) || session.personal || session.accounts[me]?.id !== actor)
      throw Error('Reopen the task to check access.');
  }
  async function call(task, action, payload = {}) {
    check(task, action);
    const result = await api('recordings', { workspace, task, action, ...payload });
    check(task, action);
    return result;
  }
  return {
    close() {
      closed = true;
    },
    async list(task) {
      const response = await call(task, 'list');
      available = response.available;
      return response.items;
    },
    capacity: async () => available,
    async save(task, video, signal, guide) {
      if (video.size > 4194304) throw Error('Choose a video up to 4 MiB.');
      check(task, 'save');
      signal?.throwIfAborted();
      if (guide !== undefined) {
        const id = await fingerprint(video);
        guide = clipGuide(guide, id);
        signal?.throwIfAborted();
        check(task, 'save');
      }
      const reader = new FileReader();
      const data = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(Error('Choose a readable file.'));
        reader.readAsDataURL(video);
      });
      signal?.throwIfAborted();
      return call(task, 'save', { type: video.type, data, guide });
    },
    async link(ref, task, start) {
      check(ref.task, 'seek');
      return call(task, 'link', { source: ref.task, id: ref.id, start });
    },
    async access({ task, id }, action) {
      const result = await call(task, action, { id });
      if (action === 'seek') return result;
      if (action === 'play' || action === 'export')
        return new Blob([Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0))], {
          type: result.type,
        });
    },
  };
}
