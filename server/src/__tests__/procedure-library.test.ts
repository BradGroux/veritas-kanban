import { expect, it } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { findProcedures, procedureGuides, starterPlaybooks } from '@veritas-kanban/shared';
import { instructions } from '../services/playbook.js';

it('keeps all SOP references current and starter instructions valid', async () => {
  const docs = new URL('../../../docs/', import.meta.url);
  const names = (await readdir(docs)).filter((name) => /^SOP-.*\.md$/.test(name));
  expect(procedureGuides.map((item) => 'SOP-' + item.slug + '.md').sort()).toEqual(names.sort());
  for (const guide of procedureGuides) {
    const file = 'SOP-' + guide.slug + '.md';
    expect(await readFile(new URL(file, docs), 'utf8'), file).toMatch(/^# SOP:/);
    expect(guide.owner && guide.cadence).toBeTruthy();
    if (guide.starter) expect(starterPlaybooks[guide.starter]).toBeDefined();
  }
  for (const draft of Object.values(starterPlaybooks)) {
    expect(instructions.parse(draft)).toEqual(draft);
    expect(draft.steps.every((step) => step.responsibility && step.proof)).toBe(true);
  }
  expect(findProcedures('SECURITY owner')).toHaveLength(1);
  expect(findProcedures('reference only').length).toBeGreaterThan(0);
});
