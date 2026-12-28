/**
 * Minimal in-memory Cloudflare Queue producer stand-in for Bun dev/preview/tests.
 */
export class BunMemoryQueue<T = unknown> {
  readonly sent: T[] = []

  async send(message: T): Promise<void> {
    this.sent.push(message)
  }

  async sendBatch(messages: Iterable<{ body: T }>): Promise<void> {
    for (const item of messages) {
      this.sent.push(item.body)
    }
  }
}
