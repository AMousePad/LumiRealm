import { expect, test } from 'bun:test';

// The backend entry installs process-wide handlers, so it runs in its own process.
test('deleting a character keeps world books the user linked to it', () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/character-delete-world-books.fixture.ts`]);
  expect(run.stderr.toString()).toBe('');
  expect(JSON.parse(run.stdout.toString())).toEqual(['imported']);
});
