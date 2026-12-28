/**
 * Web Crypto helpers for OIDC PKCE, opaque session/invitation tokens, and
 * cookie-safe hashing. Works in Cloudflare Workers and Bun.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '')
}

export function base64UrlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Invalid base64url value')
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function base64UrlEncodeString(value: string): string {
  return bytesToBase64Url(encoder.encode(value))
}

export function base64UrlDecodeString(value: string): string {
  return decoder.decode(base64UrlToBytes(value))
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength)
  crypto.getRandomValues(bytes)
  return bytesToBase64Url(bytes)
}

export async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
  return new Uint8Array(digest)
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256Bytes(value)
  let output = ''
  for (const byte of bytes) output += byte.toString(16).padStart(2, '0')
  return output
}

export async function pkceChallenge(verifier: string): Promise<string> {
  return bytesToBase64Url(await sha256Bytes(verifier))
}

export function timingSafeEqualText(left: string, right: string): boolean {
  const leftBytes = encoder.encode(left)
  const rightBytes = encoder.encode(right)
  let diff = leftBytes.length ^ rightBytes.length
  const length = Math.max(leftBytes.length, rightBytes.length)
  for (let index = 0; index < length; index += 1) {
    diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0)
  }
  return diff === 0
}

/** Keeps redirect targets on this site: leading `/`, never `//` or `\`. */
export function normalizeNextPath(value: string | null | undefined, fallback = '/'): string {
  if (!value) return fallback
  const trimmed = value.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > 512 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\')
  ) {
    return fallback
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return fallback
  }
  return trimmed
}
