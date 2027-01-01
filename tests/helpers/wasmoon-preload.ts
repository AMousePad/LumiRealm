import { mock } from 'bun:test';
import { dirname, join } from 'node:path';

mock.module('../../src/interpreter/_glue-wasm-b64.js', () => ({
  GLUE_WASM_DATA_URI: join(dirname(Bun.resolveSync('wasmoon', import.meta.dir)), 'glue.wasm'),
}));
