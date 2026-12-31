import { expect, test } from 'bun:test';

// The backend entry installs process-wide handlers, so it runs in its own process.
test('repair keeps an image journal when its character could not be looked up', () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/repair-journal-lookup-failure.fixture.ts`]);
  expect(run.stderr.toString()).toBe('');
  expect(JSON.parse(run.stdout.toString())).toEqual(['lumirealm/image_journal/unreadable.json']);
});
