// Risu's request API always resolves, so nothing here may reject: one bad URL would kill the trigger.

import { toStr } from '../../util/coerce.js';
import { makeSafeLogger } from '../../log/safe-log.js';
import type { HostCorsFetch, HostCorsResponse } from '../host.js';

const _logRequest = makeSafeLogger('runtime.lua.request');

const REQUEST_URL_MAX_LENGTH = 120;
const REQUEST_RATE_LIMIT = 5;
const REQUEST_RATE_WINDOW_MS = 60_000;
const REQUEST_BANNED_PREFIXES: readonly string[] = [
  'https://realm.risuai.net',
  'https://risuai.net',
  'https://risuai.xyz',
];

let _requestsInWindow = 0;
let _windowStartMs = 0;
let _clock: () => number = Date.now;

export function resetRequestRateLimit(): void {
  _requestsInWindow = 0;
  _windowStartMs = 0;
}

export function setRequestClock(fn: (() => number) | null): void {
  _clock = fn ?? Date.now;
}

function payload(status: number, data: string): string {
  return JSON.stringify({ status, data });
}

export interface LuaRequestDeps {
  readonly corsFetch?: HostCorsFetch | undefined;
}

// Checked in Risu's order: rejected requests still use up the rate limit.
export function makeLuaRequest(deps: LuaRequestDeps): (url: unknown) => Promise<string> {
  let warnedNoTransport = false;
  return async function luaRequest(urlVal: unknown): Promise<string> {
    const nowMs = _clock();
    if (_windowStartMs + REQUEST_RATE_WINDOW_MS < nowMs) {
      _requestsInWindow = 0;
      _windowStartMs = nowMs;
    }
    if (_requestsInWindow > REQUEST_RATE_LIMIT) {
      return payload(429, 'Too many requests. you can request 5 times per minute');
    }
    _requestsInWindow += 1;

    const url = toStr(urlVal);
    if (url.length > REQUEST_URL_MAX_LENGTH) {
      return payload(413, 'URL to large. max is 120 characters');
    }
    if (!url.startsWith('https://')) {
      return payload(400, 'Only https requests are allowed');
    }
    for (const banned of REQUEST_BANNED_PREFIXES) {
      if (url.startsWith(banned)) {
        return payload(400, 'request to ' + url + ' is not allowed');
      }
    }

    const corsFetch = deps.corsFetch;
    if (!corsFetch) {
      if (!warnedNoTransport) {
        warnedNoTransport = true;
        _logRequest.warn('corsFetch missing on HostApi — lua.request resolves {"status":400,"data":"internal error"}');
      }
      return payload(400, 'internal error');
    }

    try {
      const res: HostCorsResponse | null | undefined = await corsFetch(url, { method: 'GET' });
      const status = typeof res?.status === 'number' ? res.status : 200;
      const text = res && typeof res.text === 'function'
        ? await res.text()
        : typeof res?.body === 'string' ? res.body : toStr(res?.body);
      _logRequest.info(`GET ${url.slice(0, 120)} -> ${status} len=${text.length}`);
      return payload(status, text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      _logRequest.warn(`GET ${url.slice(0, 120)} failed: ${msg}`);
      return payload(400, 'internal error');
    }
  };
}
