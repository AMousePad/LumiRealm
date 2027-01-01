import type { ViewerAssetEntry } from '../../types/messages.js';
import { plural } from './source.js';

const VIDEO = new Set('mp4 webm mov m4v m4p ogv mkv avi 3gp mpeg mpg ts flv'.split(' '));
const AUDIO = new Set('mp3 wav ogg oga m4a aac flac opus weba'.split(' '));

export type MediaKind = 'image' | 'video' | 'audio';

export function mediaKind(ext: string | undefined): MediaKind {
  const key = ext?.toLowerCase() ?? '';
  return VIDEO.has(key) ? 'video' : AUDIO.has(key) ? 'audio' : 'image';
}

export function assetKey(asset: ViewerAssetEntry): string {
  return JSON.stringify([asset.name, asset.url, asset.ext, asset.multi]);
}

export function matching(assets: readonly ViewerAssetEntry[], query: string): readonly ViewerAssetEntry[] {
  const needle = query.trim().toLowerCase();
  return needle ? assets.filter(asset => asset.name.toLowerCase().includes(needle)) : assets;
}

/** Names from the anchor to the target in display order, or null when the anchor is not on display. */
export function rangeBetween(names: readonly string[], anchor: string | null, target: string): readonly string[] | null {
  const from = anchor === null ? -1 : names.indexOf(anchor);
  const to = names.indexOf(target);
  return from < 0 || to < 0 ? null : names.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function splitFileName(fileName: string): { name: string; ext?: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { name: fileName };
  const ext = fileName.slice(dot + 1).toLowerCase();
  return { name: fileName.slice(0, dot), ...(ext ? { ext } : {}) };
}

export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; n <= 9999; n++) if (!taken.has(`${name} (${n})`)) return `${name} (${n})`;
  return `${name} (${Date.now()})`;
}

export interface UploadFailure {
  readonly file: string;
  readonly reason: string;
}

export function describeFailures(failures: readonly UploadFailure[]): string {
  const listed = failures.slice(0, 3).map(item => `"${item.file}" (${item.reason})`).join(', ');
  return failures.length > 3 ? `${listed}, and ${failures.length - 3} more. The browser console lists them all.` : `${listed}.`;
}

export type DeleteScope = { readonly kind: 'one' } | { readonly kind: 'selected' } | { readonly kind: 'matching'; readonly query: string };

export function deletePrompt(names: readonly string[], scope: DeleteScope): string {
  const head = scope.kind === 'one' ? 'Delete this asset?'
    : scope.kind === 'selected' ? `Delete ${plural(names.length, 'selected asset')}?`
    : `Delete ${plural(names.length, 'asset')} matching "${scope.query}"?`;
  const listed = names.slice(0, 5).map(name => `  ${name}`);
  if (names.length > 5) listed.push(`  …and ${names.length - 5} more`);
  return `${head}\n\n${listed.join('\n')}\n\n${names.length === 1 ? 'Its image file is' : 'Their image files are'} deleted too, unless something else still uses ${names.length === 1 ? 'it' : 'them'}. This cannot be undone.`;
}
