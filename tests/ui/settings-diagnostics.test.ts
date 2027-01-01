import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { logStore } from '../../src/log/store.js';
import type { BackendToFrontend } from '../../src/types/messages.js';
import { answer, confirms, mount, usePage } from './settings-harness.js';

usePage();
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.useRealTimers();
  logStore.setState({ enabled: false, includeChatData: false, level: 'info' });
  logStore.clear();
});

const logState = (more: Partial<Extract<BackendToFrontend, { type: 'log_state_pushed' }>> = {}): BackendToFrontend =>
  ({ type: 'log_state_pushed', enabled: false, includeChatData: false, level: 'info', eventCount: 0, bufferBytes: 0, ...more });

describe('logging', () => {
  test('claims no counts before the first state, then adds both buffers', () => {
    const page = mount();
    expect(page.root.textContent).toContain('Loading state…');
    expect(page.input('Enable logging').disabled).toBe(true);
    logStore.setState({ enabled: true });
    logStore.push('info', 'test', 'hello');
    page.push(logState({ enabled: true, eventCount: 2, bufferBytes: 2048 }));
    expect(page.root.textContent).toContain('Logging is on. 3 events, 2.0 KB.');
  });

  test('quick changes build on each other and an older poll reply does not flip them back', () => {
    const page = mount();
    page.push(logState());
    expect(page.input('Include chat data').disabled).toBe(true);
    page.input('Enable logging').click();
    page.push(logState());
    expect(page.input('Enable logging').checked).toBe(true);
    page.input('Include chat data').click();
    expect(page.of('log_set_state').map(({ enabled, includeChatData, level }) => [enabled, includeChatData, level])).toEqual([[true, false, 'info'], [true, true, 'info']]);
  });

  test('a change lost with the connection is sent again, and one never confirmed is reported', () => {
    const page = mount();
    page.push(logState());
    page.input('Enable logging').click();
    page.panel.onReconnect!();
    expect(page.of('log_set_state').map(msg => msg.enabled)).toEqual([true, true]);
    jest.setSystemTime(Date.now() + 60_000);
    page.push(logState());
    expect(page.input('Enable logging').checked).toBe(false);
    expect(page.root.textContent).toContain('The last logging change was not saved.');
  });

  test('turning logging off warns when events would be lost', () => {
    const page = mount();
    page.push(logState({ enabled: true, eventCount: 5 }));
    answer.confirm = false;
    page.input('Enable logging').click();
    expect(confirms[0]).toContain('deletes 5 captured events');
    expect(page.input('Enable logging').checked).toBe(true);
    expect(page.of('log_set_state')).toHaveLength(0);
    answer.confirm = true;
    page.input('Enable logging').click();
    expect(page.of('log_set_state')[0]!.enabled).toBe(false);
    page.push(logState());
    page.input('Enable logging').click();
    page.push(logState({ enabled: true }));
    page.input('Enable logging').click();
    expect(confirms).toHaveLength(2);
  });

  test('Clear empties the page buffer as well', () => {
    const page = mount();
    logStore.setState({ enabled: true });
    logStore.push('info', 'test', 'hello');
    page.push(logState({ enabled: true, eventCount: 1 }));
    page.button('Clear').click();
    page.push(logState({ enabled: true }));
    expect(page.of('log_clear')).toHaveLength(1);
    expect(logStore.getState().eventCount).toBe(0);
    expect(page.root.textContent).toContain('Logging is on. 0 events, 0.0 KB.');
  });

  test('Download needs events or active logging, and its message expires', () => {
    const page = mount();
    page.push(logState());
    page.button('Download').click();
    expect(page.root.textContent).toContain('Nothing to download. Enable logging first.');
    expect(page.of('log_request_export')).toHaveLength(0);
    jest.advanceTimersByTime(6000);
    expect(page.root.textContent).not.toContain('Nothing to download');
    page.push(logState({ enabled: true }));
    page.button('Download').click();
    expect(page.of('log_request_export')).toHaveLength(1);
    page.push({ type: 'log_export_pushed', events: [], session: {} } as never);
    expect(page.root.textContent).toContain('Log downloaded. Logging is off.');
  });

  test('polls only while logging is on and the section is visible', () => {
    const page = mount();
    const polls = (): number => page.of('log_request_state').length;
    page.push(logState({ enabled: true }));
    jest.advanceTimersByTime(3000);
    expect(polls()).toBe(1);
    page.tab('Diagnostics');
    jest.advanceTimersByTime(2000);
    expect(polls()).toBe(3);
    page.root.hidden = true;
    jest.advanceTimersByTime(3000);
    expect(polls()).toBe(3);
    page.root.hidden = false;
    page.push(logState());
    jest.advanceTimersByTime(3000);
    expect(polls()).toBe(3);
    page.push(logState({ enabled: true }));
    page.panel.destroy();
    jest.advanceTimersByTime(3000);
    expect(polls()).toBe(3);
  });
});
