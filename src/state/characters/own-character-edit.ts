const expecting = new Map<string, number>();

export function expectCharacterEdit(characterId: string): void {
  expecting.set(characterId, (expecting.get(characterId) ?? 0) + 1);
}

export function consumeOwnCharacterEdit(characterId: string): boolean {
  const n = expecting.get(characterId) ?? 0;
  if (n <= 0) {
    expecting.delete(characterId);
    return false;
  }
  if (n === 1) expecting.delete(characterId);
  else expecting.set(characterId, n - 1);
  return true;
}
