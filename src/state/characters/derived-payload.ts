import type { LumirealmCharacterData } from '../../core/payload/types.js';
import { prepareBackgroundHtmlForRuntime } from '../../core/mappers/background-html.js';
import { extractLuaForTrigger } from '../viewer/trigger-lua-mutate.js';

// The runtime reads only the compiled copies, so a write to the source has no effect until they are rebuilt.
export function recompileDerivedPayload(
  cur: LumirealmCharacterData,
): { readonly next: LumirealmCharacterData; readonly changed: readonly string[] } | null {
  const changed: string[] = [];

  const nextLua = cur.payload.triggers.map((t) => extractLuaForTrigger(t));
  const luaStale = nextLua.length !== cur.payload.lua_scripts.length
    || nextLua.some((code, i) => code !== cur.payload.lua_scripts[i]);
  if (luaStale) changed.push('lua_scripts');

  // No SVG indexer here: rasterizing uploads images and rewrites the html, which only an explicit save may
  // do.
  const source = cur.payload.background_html_source;
  const nextBg = typeof source === 'string'
    ? prepareBackgroundHtmlForRuntime(source, {
        regexReplaceStrings: cur.regex_scripts.map((r) => r.replace_string ?? ''),
      }).translated
    : cur.payload.background_html;
  const bgStale = nextBg !== cur.payload.background_html;
  if (bgStale) changed.push('background_html');

  if (changed.length === 0) return null;

  return {
    next: {
      ...cur,
      payload: {
        ...cur.payload,
        ...(luaStale
          ? {
              lua_scripts: nextLua,
              requires: { ...cur.payload.requires, lua: nextLua.some((s) => s.length > 0) },
            }
          : {}),
        ...(bgStale ? { background_html: nextBg } : {}),
      },
    },
    changed,
  };
}
