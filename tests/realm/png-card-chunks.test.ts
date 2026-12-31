import { expect, test } from 'bun:test';
import { unzipSync, strFromU8 } from 'fflate';
import { PNG_SIGNATURE } from '../../src/core/import-formats/png-chunks.js';
import { convertPngCardToCharx } from '../../src/core/import-formats/png-card.js';

const encode = (description: string): string =>
  Buffer.from(JSON.stringify({ spec: 'chara_card_v3', spec_version: '3.0', data: { name: 'Ada', description } }))
    .toString('base64');

function pngWith(...chunks: readonly (readonly [string, string])[]): Uint8Array {
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    ...chunks.flatMap(([key, text]) => {
      const body = Buffer.from(`${key}\0${text}`);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(body.length);
      return [length, Buffer.from('tEXt'), body, Buffer.alloc(4)];
    }),
  ]);
}

function importedDescription(png: Uint8Array): string {
  const card = unzipSync(convertPngCardToCharx(png).bytes)['card.json']!;
  return JSON.parse(strFromU8(card)).data.description;
}

test('a card chunk over 5 MiB is imported', () => {
  const description = 'a'.repeat(4 * 1024 * 1024);
  expect(importedDescription(pngWith(['ccv3', encode(description)])).length).toBe(description.length);
});

test('the last duplicate card chunk wins', () => {
  expect(importedDescription(pngWith(['ccv3', encode('old')], ['ccv3', encode('new')]))).toBe('new');
});
