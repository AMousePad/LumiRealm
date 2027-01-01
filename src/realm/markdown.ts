const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'pre',
  'blockquote', 'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'a', 'img', 'span', 'div',
  // Card and module descriptions lean on these for license / changelog blocks.
  'details', 'summary',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);

// Bodies are CDATA, not content: unwrap would leak CSS/JS as visible text.
const DROP_TAGS = new Set([
  'style', 'script', 'noscript', 'template',
  'iframe', 'object', 'embed',
  'head', 'title', 'meta', 'link', 'base',
]);

const ALLOWED_ATTRS_PER_TAG: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'title']),
};

const ALLOWED_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const TOKEN = /\uE000(\d+)\uE001/g;

function inlineMarkdown(input: string): string {
  // Finished markup is swapped for placeholders, so emphasis and escaping never touch a URL or code.
  const done: string[] = [];
  const keep = (html: string): string => `\uE000${done.push(html) - 1}\uE001`;
  const format = (text: string): string => escapeHtml(text)
    .replace(/\n/g, '<br>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(^|\W)_([^_]+)_(?=\W|$)/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // Labels exclude both brackets, otherwise a long run of opening brackets takes quadratic time.
  let out = input.replace(/[\uE000\uE001]/g, '')
    .replace(/`([^`]+)`/g, (_m, code: string) => keep(`<code>${escapeHtml(code)}</code>`))
    .replace(/!\[([^[\]]*)\]\(((?:[^()]|\([^()]*\))+)\)/g, (_m, alt: string, src: string) =>
      keep(`<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`))
    .replace(/\[([^[\]]+)\]\(((?:[^()]|\([^()]*\))+)\)/g, (_m, text: string, href: string) =>
      keep(`<a href="${escapeHtml(href)}">${format(text)}</a>`));
  out = format(out);
  // Link text can hold placeholders of its own.
  while (TOKEN.test(out)) out = out.replace(TOKEN, (_m, index: string) => done[Number(index)]!);
  return out;
}

// A repeated marker character later on the line means inline code or strikethrough instead.
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,}(?=[^~]*$))/;

interface Fence { readonly code: string; readonly end: number }

function readFence(lines: readonly string[], start: number): Fence | null {
  const marker = FENCE.exec((lines[start] ?? '').trim())?.[1];
  if (!marker) return null;
  let end = start + 1;
  while (end < lines.length) {
    const line = (lines[end] ?? '').trim();
    if (line.startsWith(marker) && !line.replaceAll(marker[0]!, '')) break;
    end += 1;
  }
  return { code: lines.slice(start + 1, end).join('\n'), end: end + 1 };
}

function outsideFences(lines: readonly string[]): string {
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    const fence = readFence(lines, i);
    if (!fence) out.push(lines[i] ?? '');
    i = fence?.end ?? i + 1;
  }
  return out.join('\n');
}

function blockMarkdownToHtml(input: string): string {
  if (!input) return '';
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  if (containsHtmlTags(outsideFences(lines))) return input;
  const out: string[] = [];
  let i = 0;
  let para: string[] = [];
  const flushPara = (): void => {
    if (para.length === 0) return;
    const joined = para.join('\n').trim();
    if (joined) out.push(`<p>${inlineMarkdown(joined)}</p>`);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      flushPara();
      i += 1;
      continue;
    }
    const fence = readFence(lines, i);
    if (fence) {
      flushPara();
      out.push(`<pre><code>${escapeHtml(fence.code)}</code></pre>`);
      i = fence.end;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading && heading[1] && heading[2] !== undefined) {
      flushPara();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      out.push('<hr>');
      i += 1;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      flushPara();
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? '').trim())) {
        buf.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${inlineMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }
    const ulMatch = /^(?:[-*+])\s+(.*)$/.exec(trimmed);
    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      flushPara();
      const isOrdered = !!olMatch;
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        const m = isOrdered ? /^\d+\.\s+(.*)$/.exec(cur) : /^(?:[-*+])\s+(.*)$/.exec(cur);
        if (!m) break;
        items.push(`<li>${inlineMarkdown(m[1] ?? '')}</li>`);
        i += 1;
      }
      out.push(`<${isOrdered ? 'ol' : 'ul'}>${items.join('')}</${isOrdered ? 'ol' : 'ul'}>`);
      continue;
    }
    para.push(line);
    i += 1;
  }
  flushPara();
  return out.join('\n');
}

function containsHtmlTags(s: string): boolean {
  return /<[a-z][a-z0-9-]*(\s|>|\/)/i.test(s);
}

function isAllowedUrl(url: string): boolean {
  try {
    const trimmed = url.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('/')) return true;
    const parsed = new URL(trimmed, 'https://example.invalid/');
    return ALLOWED_URL_SCHEMES.has(parsed.protocol);
  } catch {
    return false;
  }
}

/** A same-origin image would make the browser send requests to the Lumiverse server with the user's session. */
function remoteImageUrl(value: string): string | null {
  const page = document.location.href;
  try {
    const url = new URL(value, page);
    const remote = (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== new URL(page).origin;
    return remote ? url.href : null;
  } catch {
    return null;
  }
}

// Numeric rather than Node.*: the `Node` global isn't guaranteed everywhere
// this renders, but nodeType values are fixed by the DOM spec.
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

function sanitizeNode(input: Node, target: Node, doc: Document): void {
  const node = input as ChildNode;
  if (node.nodeType === TEXT_NODE) {
    target.appendChild(doc.createTextNode((node as Text).data));
    return;
  }
  if (node.nodeType !== ELEMENT_NODE) return;
  const el = node as Element;
  const tagName = el.tagName.toLowerCase();
  if (DROP_TAGS.has(tagName)) return;
  if (!ALLOWED_TAGS.has(tagName)) {
    for (const child of Array.from(el.childNodes)) {
      sanitizeNode(child, target, doc);
    }
    return;
  }
  const cleanEl = doc.createElement(tagName);
  const allowedAttrs = ALLOWED_ATTRS_PER_TAG[tagName];
  if (allowedAttrs) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (!allowedAttrs.has(name)) continue;
      if (name === 'href' && !isAllowedUrl(attr.value)) continue;
      const value = name === 'src' ? remoteImageUrl(attr.value) : attr.value;
      if (value !== null) cleanEl.setAttribute(name, value);
    }
  }
  if (tagName === 'a') {
    cleanEl.setAttribute('rel', 'noopener noreferrer nofollow');
    cleanEl.setAttribute('target', '_blank');
  }
  if (tagName === 'img') {
    cleanEl.setAttribute('loading', 'lazy');
    cleanEl.setAttribute('referrerpolicy', 'no-referrer');
  }
  for (const child of Array.from(el.childNodes)) {
    sanitizeNode(child, cleanEl, doc);
  }
  target.appendChild(cleanEl);
}

/** Named controls replace a form's own properties, so forms are unwrapped with ranges, which read none of them. */
function unwrapForms(body: HTMLElement, range: Range): void {
  for (const form of Array.from(body.querySelectorAll('form'))) {
    range.selectNodeContents(form);
    const children = range.extractContents();
    range.selectNode(form);
    range.deleteContents();
    range.insertNode(children);
  }
}

export function renderDescription(raw: string): DocumentFragment {
  return sanitizeHtml(blockMarkdownToHtml(raw));
}

export function sanitizeHtml(html: string): DocumentFragment {
  const doc = document;
  const frag = doc.createDocumentFragment();
  if (!html) return frag;
  // Inert document rather than DOMParser: same no-script-execution guarantee,
  // one fewer global to depend on.
  const parsed = doc.implementation.createHTMLDocument('');
  // Named images replace properties of the document itself, so both are read before the markup goes in.
  const { body } = parsed;
  const range = parsed.createRange();
  body.innerHTML = html;
  unwrapForms(body, range);
  const wrapper = doc.createElement('div');
  for (const child of Array.from(body.childNodes)) {
    sanitizeNode(child, wrapper, doc);
  }
  for (const child of Array.from(wrapper.childNodes)) {
    frag.appendChild(child);
  }
  return frag;
}
