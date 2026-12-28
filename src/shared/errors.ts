/**
 * Shared API/domain error codes, HTTP statuses, and Indonesian copy.
 * API envelope (PRD §5.1): { error: { code, message, details } }
 * `message` is for logs; the client shows copy based on `code`.
 */
export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'SESSION_EXPIRED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'PERIOD_CLOSED',
  'MODE_LOCKED',
  'NEGATIVE_REALIZATION',
  'INSUFFICIENT_BALANCE',
  'INVITE_EXPIRED',
  'INVITE_USED',
  'INVITE_REVOKED',
  'HOUSEHOLD_FULL',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 422,
  UNAUTHENTICATED: 401,
  SESSION_EXPIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PERIOD_CLOSED: 409,
  MODE_LOCKED: 409,
  NEGATIVE_REALIZATION: 422,
  INSUFFICIENT_BALANCE: 409,
  INVITE_EXPIRED: 410,
  INVITE_USED: 410,
  INVITE_REVOKED: 410,
  HOUSEHOLD_FULL: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
}

/** Indonesian client-facing copy (rendered from `code`, never raw server text). */
export const ERROR_MESSAGES_ID: Record<ErrorCode, string> = {
  VALIDATION_ERROR: 'Isian belum benar. Periksa kembali lalu coba lagi.',
  UNAUTHENTICATED: 'Silakan masuk terlebih dahulu.',
  SESSION_EXPIRED: 'Sesi berakhir. Silakan masuk ulang; draf di perangkat tetap aman.',
  FORBIDDEN: 'Kamu tidak memiliki akses ke data ini.',
  NOT_FOUND: 'Data yang dicari tidak ditemukan.',
  CONFLICT: 'Data sudah diubah di perangkat lain. Periksa versi terbaru sebelum menyimpan.',
  PERIOD_CLOSED: 'Bulan ini sudah ditutup. Buka ulang bulan untuk mengubah data.',
  MODE_LOCKED: 'Mode pos ini terkunci karena sudah ada catatan. Perubahan bisa dilakukan bulan berikutnya.',
  NEGATIVE_REALIZATION: 'Hasil hitung negatif. Periksa saldo dan pergerakan dana sebelum menyimpan.',
  INSUFFICIENT_BALANCE: 'Saldo tersedia tidak cukup untuk alokasi ini.',
  INVITE_EXPIRED: 'Undangan sudah kedaluwarsa. Minta undangan baru.',
  INVITE_USED: 'Undangan ini sudah pernah dipakai.',
  INVITE_REVOKED: 'Undangan ini sudah dicabut oleh pembuat ruang.',
  HOUSEHOLD_FULL: 'Ruang keluarga sudah memiliki dua anggota aktif.',
  RATE_LIMITED: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.',
  INTERNAL_ERROR: 'Terjadi gangguan di server. Coba lagi beberapa saat lagi.',
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode
    message: string
    details: Record<string, unknown>
  }
}

/**
 * Application error carrying a stable code, HTTP status, log message, and
 * optional structured details. Domain and service layers throw this; routes
 * later map it to the shared JSON envelope.
 */
export class AppError extends Error {
  readonly code: ErrorCode
  readonly status: number
  readonly details: Record<string, unknown>

  constructor(code: ErrorCode, message?: string, details: Record<string, unknown> = {}) {
    super(message ?? code)
    this.name = 'AppError'
    this.code = code
    this.status = ERROR_HTTP_STATUS[code]
    this.details = details
  }

  toEnvelope(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        details: this.details,
      },
    }
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError
}
