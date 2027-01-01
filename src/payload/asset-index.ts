import type { RisuPayload } from '../core/payload/types.js';

const CCDEFAULT_PATH_MARKER = "ccdefault:" as const;

export function buildAssetIndexes(
  payload: Pick<RisuPayload, "additional_assets" | "emotion_images">,
  uploads: Readonly<Record<string, string>>,
  ccdefaultImageId?: string | null,
): {
  assetIndex: Record<string, { imageIds: string[]; ext?: string }>;
  emotionIndex: Record<string, { imageIds: string[]; ext?: string }>;
  mappedCount: number;
} {
  const assetIndex: Record<string, { imageIds: string[]; ext?: string }> = {};
  const emotionIndex: Record<string, { imageIds: string[]; ext?: string }> = {};
  let mappedCount = 0;
  // ccdefault: is Risu's "use the icon image as this asset" alias.
  const resolveImageId = (path: string): string | undefined =>
    path === CCDEFAULT_PATH_MARKER ? (ccdefaultImageId ?? undefined) : uploads[path];
  for (const a of payload.additional_assets ?? []) {
    const imageId = resolveImageId(a.path);
    if (!imageId) continue;
    const key = a.name;
    let bucket = assetIndex[key];
    if (!bucket) {
      bucket = a.ext ? { imageIds: [], ext: a.ext } : { imageIds: [] };
      assetIndex[key] = bucket;
    }
    // Risu keeps the first extension seen for a name and drops images with another one.
    if (bucket.ext === a.ext) {
      bucket.imageIds.push(imageId);
      mappedCount++;
    }
  }
  for (const a of payload.emotion_images ?? []) {
    const imageId = resolveImageId(a.path);
    if (!imageId) continue;
    const key = a.name;
    // Risu's getEmoSrc lets the last duplicate win.
    emotionIndex[key] = a.ext ? { imageIds: [imageId], ext: a.ext } : { imageIds: [imageId] };
    mappedCount++;
  }
  return { assetIndex, emotionIndex, mappedCount };
}
