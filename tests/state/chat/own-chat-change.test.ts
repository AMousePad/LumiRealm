import { describe, test, expect, beforeEach } from 'bun:test';
import {
  expectChatChange,
  consumeOwnChatChange,
  resetOwnChatChangeTracking,
  pendingOwnChatChanges,
} from '../../../src/state/chat/own-chat-change.js';

beforeEach(() => resetOwnChatChangeTracking());

describe('own-chat-change tracker', () => {
  test('empty counter: consumeOwnChatChange returns false (treats as external)', () => {
    expect(consumeOwnChatChange('chat-1')).toBe(false);
  });

  test('increment + consume: returns true (our own), counter zero after', () => {
    expectChatChange('chat-1');
    expect(pendingOwnChatChanges('chat-1')).toBe(1);
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(pendingOwnChatChanges('chat-1')).toBe(0);
  });

  test('multiple increments queue, drained one by one', () => {
    expectChatChange('chat-1');
    expectChatChange('chat-1');
    expectChatChange('chat-1');
    expect(pendingOwnChatChanges('chat-1')).toBe(3);
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(false);
  });

  test('per-chat scoping: chat-A increment doesn t consume from chat-B', () => {
    expectChatChange('chat-A');
    expect(consumeOwnChatChange('chat-B')).toBe(false);
    expect(pendingOwnChatChanges('chat-A')).toBe(1);
    expect(consumeOwnChatChange('chat-A')).toBe(true);
  });

  test('over-consume returns false but doesn t go negative', () => {
    expectChatChange('chat-1');
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(false);
    expect(consumeOwnChatChange('chat-1')).toBe(false);
    expect(pendingOwnChatChanges('chat-1')).toBe(0);
  });

  test('interleaved: own + external in mixed order', () => {
    expectChatChange('chat-1');
    expectChatChange('chat-1');
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(true);
    expect(consumeOwnChatChange('chat-1')).toBe(false);
  });

  test('counter survives between unrelated tests via beforeEach reset', () => {
    expect(pendingOwnChatChanges('chat-1')).toBe(0);
    expect(pendingOwnChatChanges('chat-2')).toBe(0);
  });
});
