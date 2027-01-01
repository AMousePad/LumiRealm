import { expect, test } from 'bun:test';

test('the preset import toast goes only to the user who imported it', () => {
  const run = Bun.spawnSync([process.execPath, `${import.meta.dir}/preset-import-toast.fixture.ts`]);
  expect(run.stderr.toString()).toBe('');
  expect(JSON.parse(run.stdout.toString())).toEqual([{ userId: 'u1' }]);
});
