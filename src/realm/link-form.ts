import { button, el } from '../ui/kit/elements.js';
import { parseRealmLink } from './link.js';

let nextId = 0;

export interface LinkFormHandle {
  readonly root: HTMLFormElement;
  focus(): void;
}

/** `startImport` returns why the import could not start, or null once it has. */
export function createLinkForm(startImport: (id: string) => string | null, onClose: () => void): LinkFormHandle {
  const errorId = `lr-realm-link-error-${nextId++}`;
  const input = el('input', 'lr-input');
  input.type = 'text';
  input.placeholder = 'realm.risuai.net/character/…';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.enterKeyHint = 'go';
  const error = el('p', 'lr-realm-link-error');
  error.id = errorId;
  error.setAttribute('role', 'alert');
  function setError(message: string): void {
    error.textContent = message;
    input.setAttribute('aria-invalid', String(message !== ''));
    if (message) input.setAttribute('aria-describedby', errorId);
    else input.removeAttribute('aria-describedby');
  }
  input.addEventListener('input', () => setError(''));
  const submit = button('Import', () => {}, { variant: 'primary', icon: 'download' });
  submit.type = 'submit';
  const root = el('form', 'lr-realm-link-form',
    el('label', 'lr-realm-link-field', el('span', 'lr-field-label', 'RisuRealm link or character ID'), input),
    el('div', 'lr-actions', button('Cancel', onClose), submit), error);
  root.noValidate = true;
  root.addEventListener('submit', event => {
    event.preventDefault();
    const id = parseRealmLink(input.value);
    const problem = id ? startImport(id) : 'That is not a RisuRealm link or character ID. Copy the link from the character page and paste it here.';
    if (problem) {
      setError(problem);
      input.focus();
      return;
    }
    onClose();
  });
  return { root, focus: () => input.focus() };
}
