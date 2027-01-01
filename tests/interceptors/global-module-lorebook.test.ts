import { expect, test } from 'bun:test';

// The backend entry installs process-wide handlers, so it runs in its own process.
test('{{lorebook}} in a prompt lists the entries of a global module after the character entries', () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/global-module-lorebook.fixture.ts`]);
  expect(run.stderr.toString()).toBe('');
  const comments = [...run.stdout.toString().matchAll(/(own|module) entry/g)].map(match => match[0]);
  expect(comments).toEqual(['own entry', 'module entry']);
});
