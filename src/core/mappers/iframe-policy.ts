const IFRAME_RE = /<iframe\b([^>]*)>[\s\S]*?<\/iframe\s*>|<iframe\b([^>]*?)\/?\s*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const YOUTUBE_EMBED_RE =
  /^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,})(?:[/?#]|$)/i;

const BOOL_PARAMS = new Set(['autoplay', 'controls', 'loop', 'mute', 'playsinline', 'rel']);
const NUMBER_PARAMS = new Set(['end', 'start']);
const TOKEN_PARAMS = new Set(['si']);
const ALLOWED_QUERY_PARAMS = new Set([...BOOL_PARAMS, ...NUMBER_PARAMS, ...TOKEN_PARAMS]);

interface ParsedYoutube {
  readonly videoId: string;
  readonly query: string;
}

function parseYoutubeSrc(rawSrc: string | null | undefined): ParsedYoutube | null {
  if (!rawSrc) return null;
  const trimmed = rawSrc.trim();
  const m = YOUTUBE_EMBED_RE.exec(trimmed);
  if (!m || !m[1]) return null;
  const videoId = m[1];
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx !== -1) return null;
  const qIdx = trimmed.indexOf('?');
  const params = new URLSearchParams();
  if (qIdx !== -1) {
    let raw = trimmed.slice(qIdx + 1);
    if (raw.includes('/')) raw = raw.slice(0, raw.indexOf('/'));
    let source: URLSearchParams;
    try {
      source = new URLSearchParams(raw);
    } catch {
      return null;
    }
    for (const [key, value] of source) {
      if (!ALLOWED_QUERY_PARAMS.has(key)) {
        // Lumi rejects the whole iframe on unknown param. Drop the param so
        // the iframe still emits, otherwise Lumi strips the entire iframe.
        continue;
      }
      if (BOOL_PARAMS.has(key)) {
        if (value !== '0' && value !== '1') continue;
      } else if (NUMBER_PARAMS.has(key)) {
        if (!/^\d{1,6}$/.test(value)) continue;
      } else if (TOKEN_PARAMS.has(key)) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) continue;
      }
      params.append(key, value);
    }
  }
  return { videoId, query: params.toString() };
}

function getSrcFromAttrs(attrs: string): string | null {
  const m = SRC_ATTR_RE.exec(attrs);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? null;
}

/** Emit Lumi-validator-compliant iframe. No surrounding text:
 *  extractTrustedYouTubeEmbed requires iframe as sole DOMParser body child. */
function trustedIframeMarkup(parsed: ParsedYoutube): string {
  const path = `/embed/${parsed.videoId}`;
  const url = parsed.query.length > 0
    ? `https://www.youtube-nocookie.com${path}?${parsed.query}`
    : `https://www.youtube-nocookie.com${path}`;
  return `<iframe src="${url}" title="YouTube video"></iframe>`;
}

export interface IframePolicyResult {
  readonly html: string;
  readonly youtubeReplaced: number;
  readonly stripped: number;
}

export function applyIframePolicy(html: string): IframePolicyResult {
  if (!html || html.indexOf('<iframe') < 0) {
    return { html, youtubeReplaced: 0, stripped: 0 };
  }
  let youtubeReplaced = 0;
  let stripped = 0;

  const out = html.replace(IFRAME_RE, (_match, pairedAttrs: string | undefined, selfAttrs: string | undefined) => {
    const attrs = pairedAttrs ?? selfAttrs ?? '';
    const src = getSrcFromAttrs(attrs);
    const parsed = parseYoutubeSrc(src);
    if (parsed) {
      youtubeReplaced += 1;
      return trustedIframeMarkup(parsed);
    }
    stripped += 1;
    return '';
  });

  return { html: out, youtubeReplaced, stripped };
}
