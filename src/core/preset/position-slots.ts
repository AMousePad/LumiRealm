const POSITION_MACRO_RE = /\{\{position::(.+?)\}\}/g;

// Mirrors Risu's sendChat resolvePosition, expanding nested pt_* slots up to maxDepth before CBS runs.
export function resolvePositionSlots(
  text: string,
  positionPt: Readonly<Record<string, string>>,
  maxDepth = 5,
): string {
  if (!text || !text.includes('{{position::')) return text;
  let current = text;
  for (let i = 0; i < maxDepth; i++) {
    let replaced = false;
    current = current.replace(POSITION_MACRO_RE, (_match, rawName: string) => {
      replaced = true;
      return Object.prototype.hasOwnProperty.call(positionPt, rawName) ? positionPt[rawName]! : '';
    });
    if (!replaced) break;
  }
  return current.replace(POSITION_MACRO_RE, '');
}
