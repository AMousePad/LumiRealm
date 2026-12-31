import { expect, test } from 'bun:test';
import { mapLoreBook } from '../../src/core/mappers/lorebook.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { runWorldInfoInterceptor } from '../../src/payload/lorebook-decorator-runtime.js';

test('blank lines before the decorator block do not turn it into body text', () => {
  const entries = mapLoreBook(['\n@@depth 3\nBODY', ' \n@@activate_only_after 99\nBODY'].map((content) =>
    loreBookSchema.parse({ key: 'k', content })), { worldBookId: 'book' });
  expect(entries[0]).toMatchObject({ content: 'BODY', position: 4, depth: 3 });
  // A row authored in the host editor reaches the runtime with its blank line intact.
  const live = { ...entries[1]!, content: '\n' + entries[1]!.content };
  const outcome = runWorldInfoInterceptor({ entries: [live], messages: [], chatTurn: 0, chatMetadata: {} });
  expect(outcome.disabled).toEqual([live.id]);
});
