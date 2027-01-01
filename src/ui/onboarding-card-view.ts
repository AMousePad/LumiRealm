import type { SpindleDOMHelper } from 'lumiverse-spindle-types';
import { rewriteCss, unprefixCssClassSelectors, unprefixHtmlClasses } from '../core/mappers/html-classes.js';
import { splitCssImports } from '../bghtml/strip-imports.js';
import { extractGlobalFontDeclarations } from '../core/mappers/font-hoist.js';

const RISU_ATTR = 'risu-';
const CARRIED_ATTR = 'data-lr-risu-';

function renameAttributes(root: ParentNode, from: string, to: string): void {
  for (const element of Array.from(root.querySelectorAll('*'))) {
    for (const { name, value } of Array.from(element.attributes)) {
      if (!name.startsWith(from)) continue;
      element.removeAttribute(name);
      element.setAttribute(to + name.slice(from.length), value);
    }
  }
}

// The host sanitizer drops <form> and unknown attributes, both of which Risu keeps.
function carryRisuMarkup(body: HTMLElement): void {
  renameAttributes(body, RISU_ATTR, CARRIED_ATTR);
  for (const form of Array.from(body.querySelectorAll('form'))) {
    const group = body.ownerDocument.createElement('div');
    for (const { name, value } of Array.from(form.attributes)) group.setAttribute(name, value);
    while (form.firstChild) group.appendChild(form.firstChild);
    form.replaceWith(group);
  }
}

// Risu's DOMPurify attribute hook keeps only http links and opens them in a new tab.
function restrictLinks(root: ParentNode): void {
  for (const link of Array.from(root.querySelectorAll('[href]'))) {
    if (!/^https?:\/\//.test(link.getAttribute('href') ?? '')) { link.removeAttribute('href'); continue; }
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
}

export interface OnboardingCardView {
  readonly element: HTMLElement;
  readonly content: HTMLElement;
  /** Returns false when the markup is unchanged, which keeps the live DOM as Svelte's @html does. */
  update(html: string): boolean;
  destroy(): void;
}

export function createOnboardingCardView(
  dom: SpindleDOMHelper,
  stylesheets: () => readonly CSSStyleSheet[],
  prose: boolean,
): OnboardingCardView {
  const element = document.createElement('div');
  Object.assign(element.style, {
    display: 'block', maxWidth: '100%', fontSize: '1rem', lineHeight: prose ? '1.75' : '1.5',
    overflowWrap: 'break-word', color: 'var(--risu-theme-textcolor)',
  });
  const root = element.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  const content = document.createElement('div');
  content.style.display = 'contents';
  if (!prose) content.className = 'not-prose';
  root.append(style, content);
  // Font faces declared inside a shadow root never load.
  const fonts = document.createElement('style');
  document.head.appendChild(fonts);
  let current: string | undefined;

  return {
    element,
    content,
    update(html) {
      root.adoptedStyleSheets = [...stylesheets()];
      if (html === current) return false;
      current = html;
      const parsed = new DOMParser().parseFromString(unprefixHtmlClasses(html), 'text/html');
      const blocks = Array.from(parsed.querySelectorAll('style'));
      const css = blocks.map((block) => block.textContent ?? '').join('\n');
      for (const block of blocks) block.remove();
      style.textContent = unprefixCssClassSelectors(rewriteCss(splitCssImports(css).rest, {
        scopePrefix: ':host ', rewriteUniversalToHost: false, rewriteClassNames: false,
      }));
      fonts.textContent = extractGlobalFontDeclarations([`<style>${css}</style>`]);
      carryRisuMarkup(parsed.body);
      const wrapper = dom.inject(document.createElement('div'), parsed.body.innerHTML);
      renameAttributes(wrapper, CARRIED_ATTR, RISU_ATTR);
      restrictLinks(wrapper);
      content.replaceChildren(...Array.from(wrapper.childNodes));
      dom.uninject(wrapper);
      return true;
    },
    destroy() {
      fonts.remove();
      element.remove();
    },
  };
}
