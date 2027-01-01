import { describe, test, expect, beforeEach } from 'bun:test';
import {
  rememberOurWrite,
  consumeIfOurWrite,
  resetRecentWrites,
  recentWritesSize,
  RECENT_WRITES_TTL_MS,
  RECENT_WRITES_MAX,
} from '../../../src/state/chat/recent-writes.js';

beforeEach(() => resetRecentWrites());

describe('recent-writes: basic round-trip', () => {
  test('remember + consume returns true on exact match (one-shot)', () => {
    rememberOurWrite('chat-1', 'msg-1', 'hello');
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'hello')).toBe(true);
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'hello')).toBe(false);
  });

  test('content mismatch returns false, entry NOT consumed (caller can re-check after revising guess)', () => {
    rememberOurWrite('chat-1', 'msg-1', 'expected');
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'different')).toBe(false);
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'expected')).toBe(true);
  });

  test('chatId mismatch is independent (not consumed by wrong chat)', () => {
    rememberOurWrite('chat-A', 'msg-1', 'X');
    expect(consumeIfOurWrite('chat-B', 'msg-1', 'X')).toBe(false);
    expect(consumeIfOurWrite('chat-A', 'msg-1', 'X')).toBe(true);
  });

  test('msgId mismatch is independent', () => {
    rememberOurWrite('chat-1', 'msg-A', 'X');
    expect(consumeIfOurWrite('chat-1', 'msg-B', 'X')).toBe(false);
    expect(consumeIfOurWrite('chat-1', 'msg-A', 'X')).toBe(true);
  });

  test('unknown key returns false cleanly', () => {
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'X')).toBe(false);
  });
});

describe('recent-writes: TTL expiration', () => {
  test('TTL constant is 60s (pinned for spec doc)', () => {
    expect(RECENT_WRITES_TTL_MS).toBe(60_000);
  });

  test('consume after TTL: returns false + drops the entry', () => {
    rememberOurWrite('chat-1', 'msg-1', 'X');
    expect(recentWritesSize()).toBe(1);
    const realNow = Date.now;
    Date.now = () => realNow() + RECENT_WRITES_TTL_MS + 1;
    try {
      expect(consumeIfOurWrite('chat-1', 'msg-1', 'X')).toBe(false);
    } finally {
      Date.now = realNow;
    }
    expect(recentWritesSize()).toBe(0);
  });
});

describe('recent-writes: LRU + bounded size', () => {
  test(`MAX cap is ${RECENT_WRITES_MAX} (pinned for spec doc)`, () => {
    expect(RECENT_WRITES_MAX).toBe(100);
  });

  test('writes beyond MAX evict oldest by ts', () => {
    const realNow = Date.now;
    let ts = 1_000_000;
    Date.now = () => ts;
    try {
      for (let i = 0; i < RECENT_WRITES_MAX; i++) {
        ts += 1;
        rememberOurWrite('chat-1', `msg-${i}`, `c-${i}`);
      }
      expect(recentWritesSize()).toBe(RECENT_WRITES_MAX);
      ts += 1000;
      rememberOurWrite('chat-1', 'msg-new', 'NEW');
      expect(consumeIfOurWrite('chat-1', 'msg-0', 'c-0')).toBe(false);
      expect(consumeIfOurWrite('chat-1', 'msg-new', 'NEW')).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  test('TTL-expired entries are dropped first when evicting', () => {
    const realNow = Date.now;
    let ts = 1_000_000;
    Date.now = () => ts;
    try {
      for (let i = 0; i < RECENT_WRITES_MAX; i++) {
        rememberOurWrite('chat-1', `stale-${i}`, `c-${i}`);
      }
      ts += RECENT_WRITES_TTL_MS + 1;
      rememberOurWrite('chat-1', 'fresh', 'FRESH');
      expect(recentWritesSize()).toBeLessThan(RECENT_WRITES_MAX);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('recent-writes: realistic resolveAndPersist round-trip', () => {
  test('write → MESSAGE_EDITED echo with our content → consumed (no re-resolve loop)', () => {
    const resolved = '<div>panel: bora_c=250</div>';
    rememberOurWrite('chat-1', 'msg-1', resolved);
    expect(consumeIfOurWrite('chat-1', 'msg-1', resolved)).toBe(true);
    expect(consumeIfOurWrite('chat-1', 'msg-1', resolved)).toBe(false);
  });

  test('user edits to byte-identical content within TTL: false-positive (documented limitation)', () => {
    const text = 'text';
    rememberOurWrite('chat-1', 'msg-1', text);
    expect(consumeIfOurWrite('chat-1', 'msg-1', text)).toBe(true);
    expect(consumeIfOurWrite('chat-1', 'msg-1', 'new-text')).toBe(false);
  });
});
