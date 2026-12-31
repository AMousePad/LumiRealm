import { expect, test } from 'bun:test';

// The backend entry installs process-wide handlers, so it runs in its own process.
test('an asset renamed over the agent bridge reaches the character asset map', () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/agent-asset-mutation.fixture.ts`]);
  expect(run.stderr.toString()).toBe('');
  expect(JSON.parse(run.stdout.toString())).toEqual([{ ok: true }, { new: 'image-1' }]);
});
