import { start, credentials } from '../../standalone/test/support.js';
import { storage } from '../../standalone/store.js';
import assert from 'node:assert/strict';

export async function team(capture) {
  const server = await start();
  try {
    const db = storage(server.dir);
    try {
      const owner = await db.auth('setup', credentials);
      const user = () => db.session(owner.key);
      const { code } = db.admin(user(), 'invite', { label: 'Reader' });
      const member = await db.auth('join', {
        ...credentials,
        name: 'Eli Park',
        username: 'reader',
        code,
      });
      db.admin(user(), 'role', { id: member.actor, role: 'viewer' });
      const state = db.read(user());
      db.write(user(), {
        ...state,
        name: credentials.name,
        data: {
          ...state.prefs,
          projects: ['Release rehearsal'],
          types: ['Work'],
          tasks: [],
          messages: [],
          templates: [],
        },
      });
      const reader = await db.auth('login', { username: 'reader', password: credentials.password });
      for (const { key } of [owner, reader]) {
        await capture({ VK_REHEARSAL_PORT: new URL(server.url).port, VK_REHEARSAL_SESSION: key });
        assert.ok(!db.session(key), 'sign out failed');
      }
    } finally {
      db.close();
    }
  } finally {
    await server.close();
  }
}
