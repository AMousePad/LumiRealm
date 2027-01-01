// Port of Risu's per-character NovelAI prompt options for Lua generateImage.

interface NaiCharacterPrompt { readonly prompt?: string; readonly negative?: string; readonly x?: unknown; readonly y?: unknown }

// NovelAI accepts centers up to 0.9 and reads (0, 0) as automatic placement.
const position = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(0.9, Math.max(0, value)) : 0;

// Stable Diffusion emphasis becomes NovelAI emphasis, while escaped parentheses stay literal.
const emphasis = (text: string): string => text.replace(/\\([()])|[()]/g, (token, escaped?: string) => escaped ?? (token === '(' ? '{' : '}'));

// An empty Lua table arrives as {}, while gaps or named keys make a non-empty object.
export function isNaiCharacterList(value: unknown): boolean {
  return value === undefined || Array.isArray(value)
    || (typeof value === 'object' && value !== null && Object.keys(value).length === 0);
}

/** NovelAI request fields for the characters, or undefined when there are none. */
export function naiCharacterRequest(options: { readonly characters?: unknown; readonly use_coords?: unknown }): Record<string, unknown> | undefined {
  const characters = (Array.isArray(options.characters) ? options.characters : []) as (NaiCharacterPrompt | null)[];
  if (characters.length === 0) return undefined;
  const rows = characters.map((character) => ({
    prompt: emphasis(character?.prompt ?? ''), negative: character?.negative ?? '',
    center: { x: position(character?.x), y: position(character?.y) },
  }));
  const useCoords = typeof options.use_coords === 'boolean' ? options.use_coords : rows.some(({ center }) => center.x !== 0 || center.y !== 0);
  return { parameters: {
    use_coords: useCoords,
    characterPrompts: rows.map(({ prompt, negative, center }) => ({ prompt, uc: negative, center, enabled: true })),
    v4_prompt: { caption: { char_captions: rows.map(({ prompt, center }) => ({ char_caption: prompt, centers: [center] })) }, use_coords: useCoords },
    v4_negative_prompt: { caption: { char_captions: rows.map(({ negative, center }) => ({ char_caption: negative, centers: [center] })) } },
  } };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const merged = (base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> => {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] = isRecord(current) && isRecord(value) ? merged(current, value) : value;
  }
  return out;
};

/** Combines the request with the connection's saved raw override, which the host would otherwise drop. The saved fields win. */
export function withSavedOverride(request: Record<string, unknown>, saved: unknown): string {
  if (typeof saved !== 'string' || !saved.trim()) return JSON.stringify(request);
  let fields: unknown;
  try { fields = JSON.parse(saved); } catch { return saved; }
  // The host reports an invalid saved override itself.
  return isRecord(fields) ? JSON.stringify(merged(request, fields)) : saved;
}

/** Puts the longer edge of a WxH resolution on the width for landscape and on the height for portrait. */
export function orientResolution(resolution: unknown, orientation: 'landscape' | 'portrait'): unknown {
  const edges = typeof resolution === 'string' ? /^(\d+)x(\d+)$/.exec(resolution.trim()) : null;
  if (!edges) return resolution;
  const [short, long] = [Number(edges[1]), Number(edges[2])].sort((a, b) => a - b);
  return orientation === 'landscape' ? `${long}x${short}` : `${short}x${long}`;
}
