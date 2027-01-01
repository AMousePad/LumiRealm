const expecting = new Map<string, number>();

export function expectChatChange(chatId: string): void {
  expecting.set(chatId, (expecting.get(chatId) ?? 0) + 1);
}

export function consumeOwnChatChange(chatId: string): boolean {
  const n = expecting.get(chatId) ?? 0;
  if (n <= 0) {
    expecting.delete(chatId);
    return false;
  }
  if (n === 1) expecting.delete(chatId);
  else expecting.set(chatId, n - 1);
  return true;
}

export function resetOwnChatChangeTracking(): void {
  expecting.clear();
}

export function pendingOwnChatChanges(chatId: string): number {
  return expecting.get(chatId) ?? 0;
}
