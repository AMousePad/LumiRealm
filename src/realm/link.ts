import { REALM_DOWNLOAD_URL } from './messages.js';

const SCHEMELESS_HOST = /^[\w-]+(?:\.[\w-]+)+(?:[:/?#]|$)/;
const REALM_HOST = /(?:^|\.)risuai\.(?:net|xyz)$/;
// Every id is a UUID or hash, so the digit keeps route names and plain words out.
const REALM_ID = /^(?=.*\d)[\w-]+$/;

export function parseRealmLink(input: string): string | null {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(SCHEMELESS_HOST.test(text) ? `https://${text}` : text, `${REALM_DOWNLOAD_URL}/`);
  } catch {
    return null;
  }
  const id = url.searchParams.get('realm') ?? url.searchParams.get('code')
    ?? (REALM_HOST.test(url.hostname) ? url.pathname.split('/').filter(Boolean).pop() : undefined);
  return id && REALM_ID.test(id) ? id : null;
}
