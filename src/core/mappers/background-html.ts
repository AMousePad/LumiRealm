import { extractGlobalFontDeclarations, prependCssToBgHtml } from "./font-hoist.js";
import {
  SvgIndexer,
  extractAndReplaceSvgs,
  type SvgRasterTask,
} from "../svg-rasterize.js";


export interface PrepareBgHtmlOpts {
  readonly regexReplaceStrings: readonly string[];
  readonly svgIndexer?: SvgIndexer;
}

export interface PreparedBgHtml {
  readonly translated: string | null;
  readonly pendingSvgs: readonly SvgRasterTask[];
  readonly svgTemplatedSkipped: number;
  readonly svgDangerousSkipped: number;
}

export function extractCardSideBackgroundHtml(
  data: { readonly source?: { readonly card: unknown } },
): string | null {
  const card = data.source?.card as
    | { data?: { extensions?: { risuai?: { backgroundHTML?: unknown } } } }
    | undefined;
  const raw = card?.data?.extensions?.risuai?.backgroundHTML;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

export function prepareBackgroundHtmlForRuntime(
  raw: string | null,
  opts: PrepareBgHtmlOpts,
): PreparedBgHtml {
  const indexer = opts.svgIndexer ?? new SvgIndexer();
  if (raw === null || raw.length === 0) {
    return {
      translated: null,
      pendingSvgs: indexer.getTasks(),
      svgTemplatedSkipped: 0,
      svgDangerousSkipped: 0,
    };
  }
  const hoistedFontCss = extractGlobalFontDeclarations(opts.regexReplaceStrings);
  let translated = hoistedFontCss
    ? (prependCssToBgHtml(raw, hoistedFontCss) ?? raw)
    : raw;
  let svgTemplatedSkipped = 0;
  let svgDangerousSkipped = 0;
  if (translated && translated.indexOf("<svg") >= 0) {
    const r = extractAndReplaceSvgs(translated, indexer);
    translated = r.rewritten;
    svgTemplatedSkipped = r.templatedSkipped;
    svgDangerousSkipped = r.dangerousSkipped;
  }
  return {
    translated,
    pendingSvgs: indexer.getTasks(),
    svgTemplatedSkipped,
    svgDangerousSkipped,
  };
}


export function expandShorthand(src: string): string {
  const n = src.length;
  const out: string[] = [];
  let i = 0;
  let runStart = 0;
  while (i < n) {
    const c = src.charCodeAt(i);
    if (c === 0x7b ) {
      if (i + 1 < n && src.charCodeAt(i + 1) === 0x7b) {
        i += 2;
        continue;
      }
      let j = i + 1;
      if (j >= n) break;
      const first = src.charCodeAt(j);
      if (!isIdentStart(first)) {
        i++;
        continue;
      }
      j++;
      while (j < n && isIdentCont(src.charCodeAt(j))) j++;
      if (j < n && src.charCodeAt(j) === 0x7d && j - i > 1) {
        out.push(src.slice(runStart, i));
        out.push("{{getvar::", src.slice(i + 1, j), "}}");
        i = j + 1;
        runStart = i;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
  out.push(src.slice(runStart, n));
  return out.join("");
}

function isIdentStart(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
}

function isIdentCont(c: number): boolean {
  return isIdentStart(c) || (c >= 0x30 && c <= 0x39);
}
