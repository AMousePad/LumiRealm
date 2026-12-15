import { fnv1a } from '../util/fnv1a.js';

// Lumiverse strips native forms. Keep the group inert and use a detached form
// solely for the browser's successful-control and submitter rules.
export function preserveRisuForms(html: string, messageId = ''): string {
  let index = 0;
  let template: HTMLTemplateElement | undefined;
  let probe: HTMLFormElement | undefined;
  if (!/risu-form\s*=/i.test(html)) return html;
  return html.replace(/<form(?=\s)((?:"[^"]*"|'[^']*'|[^"'<>])*)>([\s\S]*?)<\/form\s*>/gi,
    (original, attrs: string, body: string) => {
      if (!/\srisu-form\s*=/i.test(attrs)) return original;
      // Without a native form owner, same-name radios in adjacent panels uncheck each other.
      const prefix = 'lr-' + fnv1a(messageId) + '-' + index++ + '-';
      const scoped = body.replace(/<input\s(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, tag => {
        if (!/\stype\s*=\s*(?:"radio"|'radio'|radio(?=[\s/>]))/i.test(tag)) return tag;
        template ??= document.createElement('template');
        probe ??= document.createElement('form');
        template.innerHTML = tag;
        const input = template.content.querySelector('input');
        // Prefixing a clobbering name would hide it from the host's DOMPurify check.
        if (!input?.name || input.name.trim() in document || input.name.trim() in probe) return tag;
        input.name = prefix + input.name;
        return input.outerHTML;
      });
      return '<div data-lr-form="' + prefix + '"' + attrs + '>' + scoped + '</div>';
    });
}

export type FormAction = { type: 'form'; chatId: string; value: string; meta: string };

type Control = HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement;

const groupSelector = '[data-lr-form][risu-form]';
const implicitTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number']);

export function formTarget(target: Element, event: Event): Element | null {
  if (event.type === 'keydown') {
    const key = event as KeyboardEvent;
    if (key.key !== 'Enter' || key.isComposing || !(target instanceof HTMLInputElement) || !implicitTypes.has(target.type)) return null;
    return target.closest(groupSelector) ? target : null;
  }
  const button = target.closest<HTMLButtonElement | HTMLInputElement>('button, input');
  return button && (button.type === 'submit' || button.type === 'image') && button.closest(groupSelector) ? button : null;
}

export function readRisuForm(target: Element, implicit: boolean, chatId: string): FormAction | null {
  const group = target.closest(groupSelector);
  const value = group?.getAttribute('risu-form');
  if (!group || !value) return null;
  const fields = Array.from(group.querySelectorAll<Control>('input,button,textarea,select'))
    .filter(field => field.closest(groupSelector) === group);
  const submitter = implicit ? fields.find(field => field.type === 'submit' || field.type === 'image') : target;
  if (implicit && submitter instanceof HTMLElement) {
    submitter.click();
    return null;
  }
  if (submitter?.matches(':disabled')) return null;
  if (!submitter && fields.filter(field => field instanceof HTMLInputElement && implicitTypes.has(field.type)).length > 1) return null;
  const prefix = group.getAttribute('data-lr-form')!;
  const form = group.ownerDocument.createElement('form');
  let button: Control | undefined;
  const validate = !group.hasAttribute('novalidate') && !submitter?.hasAttribute('formnovalidate');
  for (const field of fields) {
    if (field.matches(':disabled')) continue;
    if (validate && !field.reportValidity()) return null;
    const copy = field.cloneNode(true) as Control;
    copy.removeAttribute('form');
    if (copy.type === 'radio' && copy.name.startsWith(prefix)) copy.name = copy.name.slice(prefix.length);
    if (copy instanceof HTMLSelectElement && field instanceof HTMLSelectElement) {
      for (const option of field.options) copy.options[option.index]!.selected = option.selected;
    }
    Node.prototype.appendChild.call(form, copy);
    if (field === submitter) button = copy;
  }
  if (submitter && !button) return null;
  const data: Record<string, FormDataEntryValue | FormDataEntryValue[]> = Object.create(null);
  for (const [key, item] of new FormData(form, button)) {
    const old = data[key];
    if (Array.isArray(old)) old.push(item);
    else data[key] = old === undefined ? item : [old, item];
  }
  return { type: 'form', chatId, value, meta: JSON.stringify({ data }) };
}
