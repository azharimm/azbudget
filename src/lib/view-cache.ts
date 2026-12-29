const viewCache = new Map<string, unknown>()

/**
 * In-memory stale-while-revalidate cache for page workspaces so switching tabs
 * renders cached data immediately without flashing loading skeletons.
 */
export function getCachedView<T>(key: string): T | undefined {
  return viewCache.get(key) as T | undefined
}

export function setCachedView<T>(key: string, data: T): void {
  viewCache.set(key, data)
}

export function clearViewCache(): void {
  viewCache.clear()
}
