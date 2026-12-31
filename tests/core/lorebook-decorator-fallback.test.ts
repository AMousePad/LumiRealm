import { expect, test } from 'bun:test';
import { mapLoreBook } from '../../src/core/mappers/lorebook.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { runWorldInfoInterceptor } from '../../src/payload/lorebook-decorator-runtime.js';

const map = (content: string) =>
  mapLoreBook([loreBookSchema.parse({ key: 'k', content })], { worldBookId: 'book' })[0]!;
const disabled = (content: string) =>
  runWorldInfoInterceptor({ entries: [map(content)], messages: [], chatTurn: 0, chatMetadata: {} }).disabled.length > 0;

test('a fallback runs after a decorator Risu recognises but does not support', () => {
  expect(map('@@instruct_depth 4\n@@@depth 4\nBODY')).toMatchObject({ position: 4, depth: 4 });
  expect(map('@@is_user_icon a\n@@@dont_activate\nBODY').disabled).toBe(true);
  expect(map('@@activate_only_after x\n@@@dont_activate\nBODY').disabled).toBe(true);
});

test('a fallback after a working decorator is not evaluated as a gate', () => {
  expect(disabled('@@role user\n@@@activate_only_after 99\nBODY')).toBe(false);
  expect(disabled('@@instruct_depth 1\n@@@activate_only_after 99\nBODY')).toBe(true);
});
