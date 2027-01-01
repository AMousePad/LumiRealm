import { afterEach, beforeEach, expect, test } from 'bun:test';
import { setupPickModal, type PickModalHandle } from '../../src/ui/pick-modal.js';
import { createModalHarness, type ModalHarness } from './modal-harness.js';

let h: ModalHarness;
let picks: PickModalHandle;
beforeEach(() => { h = createModalHarness(); picks = setupPickModal(h); });
afterEach(async () => { picks.destroy(); await h.dispose(); });

const ask = (...options: string[]) => picks.handleBackendMessage({ type: 'request_pick', requestId: 'pick', title: 'Pick', options });
const buttons = () => Array.from(document.querySelectorAll('button'));

test('duplicate and empty options stay separate and answer with their index', async () => {
  ask('Same', '', 'Same');
  expect(buttons().map(node => node.textContent)).toEqual(['Same', '', 'Same', 'Cancel']);
  expect(buttons()[1]!.getAttribute('aria-label')).toBeTruthy();
  await Promise.resolve();
  expect(document.activeElement).toBe(buttons()[0]!);
  buttons()[2]!.click();
  picks.destroy();
  expect(h.sent).toEqual([{ type: 'pick_resolved', requestId: 'pick', value: '2' }]);
});

test.each(['Cancel', 'host', 'destroy'])('closing through %s answers null once', how => {
  ask('A');
  if (how === 'Cancel') h.button('Cancel').click();
  else if (how === 'host') h.dismiss(h.roots()[0]!);
  else picks.destroy();
  expect(h.sent).toEqual([{ type: 'pick_resolved', requestId: 'pick', value: null }]);
});
