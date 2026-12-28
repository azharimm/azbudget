/**
 * Minimal in-memory / local-disk Cloudflare R2Bucket stand-in for Bun dev,
 * preview, and worker tests. Supports get/put/delete/list used by backup jobs.
 */
interface StoredObject {
  bytes: Uint8Array
  uploaded: Date
  httpMetadata?: R2HTTPMetadata
  customMetadata?: Record<string, string>
}

function toBytes(value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob): Promise<Uint8Array> {
  if (typeof value === 'string') return Promise.resolve(new TextEncoder().encode(value))
  if (value instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(value.slice(0)))
  if (ArrayBuffer.isView(value)) {
    return Promise.resolve(new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)))
  }
  if (value instanceof Blob) return value.arrayBuffer().then((buf) => new Uint8Array(buf))
  return new Response(value).arrayBuffer().then((buf) => new Uint8Array(buf))
}

export class BunMemoryR2 {
  private readonly objects = new Map<string, StoredObject>()

  async get(key: string): Promise<R2ObjectBody | null> {
    const entry = this.objects.get(key)
    if (!entry) return null
    const copy = entry.bytes.slice()
    return {
      key,
      version: '1',
      size: copy.byteLength,
      etag: `etag-${copy.byteLength}`,
      httpEtag: `"etag-${copy.byteLength}"`,
      uploaded: entry.uploaded,
      httpMetadata: entry.httpMetadata ?? {},
      customMetadata: entry.customMetadata ?? {},
      checksums: { toJSON: () => ({}) },
      storageClass: 'Standard',
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(copy)
          controller.close()
        },
      }),
      bodyUsed: false,
      async arrayBuffer() {
        return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)
      },
      async text() {
        return new TextDecoder().decode(copy)
      },
      async json<T>() {
        return JSON.parse(new TextDecoder().decode(copy)) as T
      },
      async blob() {
        return new Blob([copy])
      },
      async bytes() {
        return copy
      },
      writeHttpMetadata() {},
    } as unknown as R2ObjectBody
  }

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob | null,
    options?: R2PutOptions,
  ): Promise<R2Object> {
    const bytes = value === null ? new Uint8Array(0) : await toBytes(value)
    const uploaded = new Date()
    const httpMetadata = options?.httpMetadata && !(options.httpMetadata instanceof Headers)
      ? options.httpMetadata
      : undefined
    const entry: StoredObject = {
      bytes,
      uploaded,
      httpMetadata,
      customMetadata: options?.customMetadata,
    }
    this.objects.set(key, entry)
    return {
      key,
      version: '1',
      size: bytes.byteLength,
      etag: `etag-${bytes.byteLength}`,
      httpEtag: `"etag-${bytes.byteLength}"`,
      uploaded,
      httpMetadata: entry.httpMetadata ?? {},
      customMetadata: entry.customMetadata ?? {},
      checksums: { toJSON: () => ({}) },
      storageClass: 'Standard',
      writeHttpMetadata() {},
    } as unknown as R2Object
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys]
    for (const key of list) this.objects.delete(key)
  }

  async list(options?: R2ListOptions): Promise<R2Objects> {
    const prefix = options?.prefix ?? ''
    const limit = options?.limit ?? 1000
    const matched = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, limit)
      .map(([key, entry]) => ({
        key,
        version: '1',
        size: entry.bytes.byteLength,
        etag: `etag-${entry.bytes.byteLength}`,
        httpEtag: `"etag-${entry.bytes.byteLength}"`,
        uploaded: entry.uploaded,
        httpMetadata: entry.httpMetadata ?? {},
        customMetadata: entry.customMetadata ?? {},
        checksums: { toJSON: () => ({}) },
        storageClass: 'Standard',
        writeHttpMetadata() {},
      })) as unknown as R2Object[]
    return {
      objects: matched,
      truncated: false,
      delimitedPrefixes: [],
    }
  }
}
