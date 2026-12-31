// Installed exclusively in the bundled planner. The player uses another Chrome profile.
(config) => {
  const pending = new Map(),
    queue = [];
  let sequence = 0,
    failed = false;
  let urls = [],
    chunks = [];
  window.demoStudio = (action, data) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      if (pending.size >= 16 || JSON.stringify([action, data]).length > 1048576)
        return reject(Error('Check the plan size and wait for the current action.'));
      pending.set(id, { resolve, reject });
      queue.push({ id, action, data });
    });
  window.vkPlanner = {
    next() {
      if (failed) throw Error('Planner unavailable');
      return queue.shift() ?? null;
    },
    chunk(encoded) {
      chunks.push(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
    },
    finish(id, result, error, captions) {
      const request = pending.get(id);
      pending.delete(id);
      if (error) return request.reject(Error(error));
      if (captions) {
        for (const url of urls) URL.revokeObjectURL(url);
        result.videoURL = URL.createObjectURL(new Blob(chunks, { type: 'video/mp4' }));
        result.captionsURL = URL.createObjectURL(new Blob([captions], { type: 'text/vtt' }));
        urls = [result.videoURL, result.captionsURL];
        chunks = [];
      }
      request.resolve(result);
    },
  };
  import(location.origin + '/demo-editor.js')
    .then((m) => m.openPlanner(config))
    .catch(() => {
      failed = true;
    });
  return true;
};
