import { expect, test } from 'bun:test';
import { parseRealmLink } from '../../src/realm/link.js';

const ID = '7f3c9a10-52be-4d1e-9f00-1234567890ab';

test.each([
  ID,
  `  ${ID}\n`,
  `realm.risuai.net/character/${ID}`,
  `https://realm.risuai.net/character/${ID}`,
  `https://realm.risuai.net/character/${ID}/`,
  `https://realm.risuai.net/character/${ID}?x=1`,
  `https://realm.risuai.net/character/${ID}#top`,
  `HTTPS://REALM.RISUAI.NET/character/${ID}`,
  `?realm=${ID}`,
  `?code=${ID}`,
  `https://risuai.xyz/?realm=${ID}&x=1`,
  `risuai.xyz/?realm=${ID}`,
])('accepts %s', input => {
  expect(parseRealmLink(input)).toBe(ID);
});

test.each([
  '', '   ', 'hello', 'hello world 1', 'https://', 'https://realm.risuai.net/', 'https://realm.risuai.net/character/',
  'realm.risuai.net', `https://example.com/character/${ID}`, `?x=${ID}`, '?realm=../../etc/1', 'javascript:alert(1)',
])('rejects %p', input => {
  expect(parseRealmLink(input)).toBeNull();
});
