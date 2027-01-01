import { el } from './elements.js';

const TOAST_MS = 5000;

export function showToast(message: string): void {
  let stack = document.querySelector<HTMLElement>('body > .lr-toasts');
  if (!stack) {
    stack = el('div', 'lr-surface lr-toasts');
    stack.setAttribute('role', 'status');
    document.body.append(stack);
  }
  const host = stack;
  const node = el('div', 'lr-toast', message);
  host.append(node);
  setTimeout(() => {
    node.remove();
    if (!host.childElementCount) host.remove();
  }, TOAST_MS);
}
