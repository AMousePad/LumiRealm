import { normalizeMacroName } from '../../core/cbs/index.js';
import type { EvaluatorCtx } from './types.js';

export const ASSET_MACROS = 'raw|path|img|image|video|audio|bgm|bg|emotion|asset|video-img|source';
const assets = new Set(ASSET_MACROS.split('|').map(normalizeMacroName));
const assetsAndInlays = new Set([...assets, 'inlay', 'inlayed', 'inlayeddata']);

function keep(names: ReadonlySet<string>): NonNullable<EvaluatorCtx['resolveLeaf']> {
  return (name, _args, raw) => raw !== undefined && names.has(normalizeMacroName(name))
    ? { text: `{{${raw}}}`, terminal: true }
    : undefined;
}

// Risu resolves these only while it renders a message, so its parser and every prompt leave them as text.
export const keepAssetMacros = keep(assets);
export const keepMediaMacros = keep(assetsAndInlays);
