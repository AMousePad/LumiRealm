export interface UserStorageLike {
  getJson<T>(
    path: string,
    opts?: { fallback?: T; userId?: string | undefined },
  ): Promise<T>;
  setJson(
    path: string,
    value: unknown,
    opts?: { userId?: string | undefined },
  ): Promise<void>;
  delete(path: string, userId?: string): Promise<void>;
}
