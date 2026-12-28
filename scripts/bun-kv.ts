/**
 * Minimal in-memory Cloudflare KV stand-in for Bun dev/preview/tests. Only the
 * methods AzBudget uses for short-lived OAuth state are implemented.
 */
export class BunMemoryKv {
  private readonly entries = new Map<string, { value: string; expiresAt: number | null }>()

  async get(key: string, options?: string | { type?: string }): Promise<unknown> {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.entries.delete(key)
      return null
    }
    const type = typeof options === 'string' ? options : options?.type
    if (type === 'json') {
      try {
        return JSON.parse(entry.value)
      } catch {
        return null
      }
    }
    if (type === 'arrayBuffer') return new TextEncoder().encode(entry.value).buffer
    return entry.value
  }

  async put(key: string, value: string | ArrayBuffer | ArrayBufferView, options?: { expirationTtl?: number; expiration?: number }): Promise<void> {
    let text: string
    if (typeof value === 'string') text = value
    else if (value instanceof ArrayBuffer) text = new TextDecoder().decode(value)
    else text = new TextDecoder().decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    let expiresAt: number | null = null
    if (options?.expiration !== undefined) expiresAt = options.expiration * 1000
    else if (options?.expirationTtl !== undefined) expiresAt = Date.now() + options.expirationTtl * 1000
    this.entries.set(key, { value: text, expiresAt })
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key)
  }

  async list(): Promise<{ keys: never[]; list_complete: boolean; cacheStatus: null }> {
    return { keys: [], list_complete: true, cacheStatus: null }
  }
}
