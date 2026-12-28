import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FrontendRuntimeState } from '../../src/frontend-lua/state.js';

const base = process.env.BASELINE_DIR;
if (!base) throw Error('Set BASELINE_DIR to the comparison checkout');
const before = await import(pathToFileURL(resolve(base, 'src/frontend-lua/state.ts')).href);
const create = (State: typeof FrontendRuntimeState) => new State({
  revision: { epoch: 'host', sequence: 1 }, chat: { id: 'chat', metadata: {} },
  character: { id: 'character' }, persona: null, globalVariables: {},
  messages: Array.from({ length: 1000 }, (_, i) => ({
    id: String(i), index_in_chat: i, role: i % 2 ? 'user' : 'assistant', content: 'row '.repeat(250) + i,
  })),
  lore: Array.from({ length: 500 }, (_, i) => ({
    id: String(i), world_book_id: 'book', order_value: i, key: 'key' + i, content: 'entry '.repeat(80) + i,
  })),
}, async () => { throw Error('Unexpected write'); }, () => {});

const states = [create(before.FrontendRuntimeState), create(FrontendRuntimeState)] as const;
for (const method of ['hostMessages', 'lore'] as const) {
  const expected = states[0][method]();
  assert.deepEqual(states[1][method](), expected);
  const times = [[], []] as [number[], number[]];
  for (let round = -2; round < 7; round++) {
    for (const side of round % 2 ? [1, 0] as const : [0, 1] as const) {
      const start = performance.now();
      let count = 0;
      for (let i = 0; i < 30; i++) count += states[side][method]().length;
      const elapsed = performance.now() - start;
      assert.equal(count, 30 * expected.length);
      if (round >= 0) times[side].push(elapsed / 30);
    }
  }
  const [beforeMs, afterMs] = times.map(values => values.sort((a, b) => a - b)[3]);
  console.log(JSON.stringify({ method, rows: expected.length, beforeMs, afterMs }));
}
