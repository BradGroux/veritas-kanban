import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { check, digest } from "./store.js";

export function teamChatModels(dir, provider, extraModels, monthlyLimit) {
  const names = [provider.model, ...extraModels.split(",").map(name => name.trim()).filter(Boolean)];
  if (names.length > 20 || new Set(names).size !== names.length ||
      names.some(name => !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(name)))
    throw Error("Configure up to 20 distinct workspace model IDs.");
  const catalog = new Map(names.map((model, index) => [
    index ? "Workspace model:" + model : "Workspace model", { ...provider, model },
  ]));
  const providerSession = randomUUID();
  const db = new DatabaseSync(join(dir, "team-chat.sqlite"));
  db.exec(`CREATE TABLE IF NOT EXISTS approved_models (
    id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, models TEXT NOT NULL
  )`);
  const read = db.prepare("SELECT revision, models FROM approved_models WHERE id = 1");
  const write = db.prepare(`INSERT INTO approved_models VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, models = excluded.models`);
  function config() {
    const row = read.get();
    const approved = new Set(row ? JSON.parse(row.models) : [provider.model]);
    const revision = digest(JSON.stringify([row?.revision ?? 0, names]));
    return { approved, revision, version: row?.revision ?? 0 };
  }
  function approvedModels() {
    const { approved } = config();
    return [...catalog].filter(([, model]) => approved.has(model.model))
      .map(([engine, model]) => ({ engine, model: model.model }));
  }
  function settings() {
    const { approved, revision } = config();
    return { revision, monthlyLimit, models: names.map(model => ({ model, approved: approved.has(model) })) };
  }
  return {
    approvedModels,
    settings,
    update({ revision, models }) {
      const current = config();
      check(revision === current.revision, "Model settings changed. Refresh and review the current settings.", 409);
      check(Array.isArray(models) && models.length <= names.length && new Set(models).size === models.length &&
        models.every(model => names.includes(model)), "Choose models configured on this host.");
      write.run(current.version + 1, JSON.stringify(models));
      return settings();
    },
    resolve(engine) {
      const model = catalog.get(engine);
      if (!model) return;
      const { approved, revision } = config();
      if (approved.has(model.model)) return { ...model, managed: true, generation: providerSession + ":" + revision };
    },
  };
}
