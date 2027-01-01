import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { renderDescription } from '../../src/realm/markdown.js';

let win: Window;
let original: PropertyDescriptor | undefined;
beforeEach(() => {
  win = new Window({ url: 'https://lumiverse.test/chat/1' });
  original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: win.document });
});
afterEach(async () => {
  await win.happyDOM.close();
  if (original) Object.defineProperty(globalThis, 'document', original);
  else Reflect.deleteProperty(globalThis, 'document');
});

function render(raw: string): HTMLElement {
  const host = document.createElement('div');
  host.append(renderDescription(raw));
  return host;
}

test('links and images keep every URL parameter', () => {
  const host = render('[a & b](https://example.com/?a=1&b=2) ![c & d](https://example.com/i.png?a=1&b=2)');
  expect(host.querySelector('a')!.getAttribute('href')).toBe('https://example.com/?a=1&b=2');
  expect(host.querySelector('a')!.textContent).toBe('a & b');
  expect(host.querySelector('img')!.getAttribute('src')).toBe('https://example.com/i.png?a=1&b=2');
  expect(host.querySelector('img')!.getAttribute('alt')).toBe('c & d');
});

test('inline code shows its text literally', () => {
  expect(render('Use `a && b < c **d**`').querySelector('code')!.textContent).toBe('a && b < c **d**');
});

test('emphasis never changes a URL', () => {
  const host = render('__bold [x](https://example.com/_a_/__b__/*c*) text__ and [**y**](https://example.com/__init__)');
  const [first, second] = host.querySelectorAll('a');
  expect(first!.getAttribute('href')).toBe('https://example.com/_a_/__b__/*c*');
  expect(second!.getAttribute('href')).toBe('https://example.com/__init__');
  expect(second!.querySelector('strong')!.textContent).toBe('y');
  expect(host.querySelector('strong')!.textContent).toBe('bold x text');
});

test('an image can be a link', () => {
  const host = render('[![alt](https://example.com/i.png)](https://example.com/page)');
  expect(host.querySelector('a[href="https://example.com/page"] > img')!.getAttribute('src')).toBe('https://example.com/i.png');
});

test.each(['```', '~~~'])('renders %s fences as a code block', fence => {
  const host = render(`Before\n${fence}html\n<b>one</b> & **two**\n\n# three\n${fence}\nAfter **bold**`);
  expect(host.querySelector('pre > code')!.textContent).toBe('<b>one</b> & **two**\n\n# three');
  expect(Array.from(host.querySelectorAll('p'), node => node.textContent)).toEqual(['Before', 'After bold']);
});

test('an unfinished fence runs to the end, and inline backticks do not start one', () => {
  expect(render('```\nrest\nof it').querySelector('pre')!.textContent).toBe('rest\nof it');
  expect(render('```inline``` text\n\nnext').querySelector('pre')).toBeNull();
});

test('a surplus closing tag does not drop what follows', () => {
  expect(render('<div>one</div></div><p>two</p></body><p>three</p>').textContent).toBe('onetwothree');
});

test.each([
  '/api/v1/logout', 'api/v1/logout', '?x=1', '', 'https:/api', 'https:api', '\\\\lumiverse.test/x', '//lumiverse.test/x',
  'https://lumiverse.test/x', 'ht\ntps:/api', 'data:image/png;base64,AA', 'blob:https://example.com/1', 'javascript:alert(1)',
])('never loads image URL %p', src => {
  const host = document.createElement('div');
  const source = document.createElement('img');
  source.setAttribute('src', src);
  source.setAttribute('alt', 'kept');
  host.append(renderDescription(source.outerHTML));
  expect(host.querySelector('img')!.hasAttribute('src')).toBe(false);
  expect(host.querySelector('img')!.getAttribute('alt')).toBe('kept');
});

test('remote images load lazily without a referrer', () => {
  const image = render('<img src="//example.com/a.png" onerror="alert(1)" style="x">').querySelector('img')!;
  expect(Object.fromEntries(Array.from(image.attributes, attr => [attr.name, attr.value]))).toEqual({
    src: 'https://example.com/a.png', loading: 'lazy', referrerpolicy: 'no-referrer',
  });
});

test('keeps removing active content, attributes and unsafe links', () => {
  const host = render('<style>x</style><script>y</script><center class="c">kept</center><a href="java\tscript:alert(1)" onclick="z">link</a><iframe>frame</iframe><!-- note -->');
  expect(host.innerHTML).toBe('kept<a rel="noopener noreferrer nofollow" target="_blank">link</a>');
});

test('markup cannot be smuggled through code, link text or placeholder characters', () => {
  const host = render('`\\<img src=x>` [x"onclick="y](https://example.com/"onclick="z) \uE0000\uE001');
  for (const node of host.querySelectorAll('*')) expect(node.hasAttribute('onclick')).toBe(false);
  expect(render('[x](javascript:alert(1))').querySelector('a')!.hasAttribute('href')).toBe(false);
  expect(render('a \uE0005\uE001 b').textContent).toBe('a 5 b');
});

test('blocks still render', () => {
  const host = render('# Title\n\n> one\n> two\n\n- a\n- b\n\n1. c\n\n---\n\nline one\nline two with snake_case_name and ~~gone~~');
  expect(host.querySelector('h1')!.textContent).toBe('Title');
  expect(host.querySelector('blockquote')!.innerHTML).toBe('one<br>two');
  expect(host.querySelectorAll('ul > li')).toHaveLength(2);
  expect(host.querySelectorAll('ol > li')).toHaveLength(1);
  expect(host.querySelector('hr')).not.toBeNull();
  expect(host.querySelector('p')!.innerHTML).toBe('line one<br>line two with snake_case_name and <del>gone</del>');
});

test.each(['tagName', 'attributes', 'childNodes', 'parentNode', 'nodeType', 'replaceWith', 'remove'])('a form control named %s cannot break or bypass sanitising', name => {
  const host = render(`<p>before</p><form><input name="${name}"><b onclick="x">kept</b><script>bad</script></form><img name="body" src="https://example.com/a.png"><p>after</p>`);
  expect(host.textContent).toBe('beforekeptafter');
  expect(host.querySelector('form, input, script, [onclick], [name]')).toBeNull();
});

test('nested forms are all unwrapped', () => {
  expect(render('<form>a<div><form>b</form></div>c</form>d').innerHTML).not.toContain('form');
});

test.each(['[', '![', '[a](', '![a]('])('a long run of %p renders quickly', piece => {
  const started = performance.now();
  render(piece.repeat(80_000 / piece.length));
  expect(performance.now() - started).toBeLessThan(1000);
});
