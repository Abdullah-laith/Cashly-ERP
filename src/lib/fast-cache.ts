'use client';

type Entry<T> = { value: T; expiresAt: number };

const cache = new Map<string, Entry<unknown>>();
export const CACHE_TTL = 5 * 60 * 1000;

export function getCached<T>(key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) { cache.delete(key); return undefined; }
  return entry.value as T;
}

export function setCached<T>(key: string, value: T, ttl = CACHE_TTL): T {
  cache.set(key, { value, expiresAt: Date.now() + ttl });
  return value;
}

export function invalidateCache(prefix: string) {
  for (const key of cache.keys()) if (key === prefix || key.startsWith(`${prefix}:`)) cache.delete(key);
}

export async function staleWhileRevalidate<T>(key: string, loader: () => Promise<T>, onUpdate?: (value: T) => void): Promise<T> {
  const cached = getCached<T>(key);
  if (cached !== undefined) {
    onUpdate?.(cached);
    void loader().then(value => { setCached(key, value); onUpdate?.(value); }).catch(error => console.error(`Failed to revalidate ${key}:`, error));
    return cached;
  }
  const value = await loader();
  setCached(key, value);
  onUpdate?.(value);
  return value;
}
