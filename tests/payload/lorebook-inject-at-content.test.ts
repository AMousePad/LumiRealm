import { expect, test } from 'bun:test';
import { mapLoreBook } from '../../src/core/mappers/lorebook.js';
import { loreBookSchema } from '../../src/core/schemas/lorebook.js';
import { runWorldInfoInterceptor } from '../../src/payload/lorebook-decorator-runtime.js';

test('an imported inject_at entry injects its body without the decorator lines', () => {
  const entries = mapLoreBook([loreBookSchema.parse({
    alwaysActive: true, content: '@@inject_at description\n@@inject_prepend\nBODY',
  })], { worldBookId: 'book' });
  const { injectAt } = runWorldInfoInterceptor({ entries, messages: [], chatTurn: 0, chatMetadata: {} });
  expect(injectAt).toMatchObject([{ loc: 'description', operation: 'prepend', content: 'BODY' }]);
});
