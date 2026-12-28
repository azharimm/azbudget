/**
 * Identity, session, and profile services for Phase 2.
 *
 * Session tokens are opaque random strings; only their SHA-256 hash is stored
 * in D1 (`sessions.id_hash`). Every authenticated request re-reads the session
 * and active membership so revoked access or removed members lose access on
 * the very next request.
 */
import { AppError } from '../../shared/errors'
import { LIMITS } from '../../shared/constants'
import {
  profileUpdateSchema,
  type MeResponse,
  type MemberSummary,
  type MembershipSummary,
  type ProfileUpdateInput,
  type SessionUser,
} from '../../shared/auth'
import type { HouseholdRow, UserRow } from '../db/queries'
import { newId, parseInput } from './helpers'
import { sha256Hex, randomToken } from '../auth/crypto'
import { toSessionUser } from '../auth/oidc'

export interface OidcIdentity {
  issuer: string
  subject: string
  email: string
  name: string
  avatarUrl: string | null
}

export interface ActiveMembership {
  role: 'owner' | 'member'
  joinedAt: string
  household: HouseholdRow
}

export interface AuthenticatedIdentity {
  user: UserRow
  sessionIdHash: string
  sessionExpiresAt: string
  membership: ActiveMembership | null
}

export type SessionResolution =
  | { ok: true; auth: AuthenticatedIdentity }
  | { ok: false; reason: 'missing' | 'expired' | 'revoked' | 'invalid' }

interface RawUserRow {
  id: string
  oidc_issuer: string
  oidc_sub: string
  email: string
  name: string
  avatar_url: string | null
  locale: string
  theme: string
  created_at: string
  updated_at: string
  deleted_at: string | null
}

interface RawHouseholdRow {
  id: string
  name: string
  timezone: string
  currency: string
  created_by: string
  created_at: string
  updated_at: string
  deleted_at: string | null
}

function mapUser(row: RawUserRow): UserRow {
  return {
    id: row.id,
    oidcIssuer: row.oidc_issuer,
    oidcSub: row.oidc_sub,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    locale: row.locale,
    theme: row.theme,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  }
}

export function mapHousehold(row: RawHouseholdRow): HouseholdRow {
  return {
    id: row.id,
    name: row.name,
    timezone: row.timezone,
    currency: row.currency,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  }
}

export async function upsertUserByOidc(
  db: D1Database,
  identity: OidcIdentity,
  now: string,
): Promise<UserRow> {
  const row = await db
    .prepare(
      `INSERT INTO users (id, oidc_issuer, oidc_sub, email, name, avatar_url, locale, theme, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'id', 'system', ?, ?)
       ON CONFLICT(oidc_issuer, oidc_sub) DO UPDATE SET
         email = excluded.email,
         name = excluded.name,
         avatar_url = COALESCE(excluded.avatar_url, users.avatar_url),
         updated_at = excluded.updated_at
       RETURNING *`,
    )
    .bind(
      newId(),
      identity.issuer,
      identity.subject,
      identity.email,
      identity.name,
      identity.avatarUrl,
      now,
      now,
    )
    .first<RawUserRow>()
  if (!row) throw new AppError('INTERNAL_ERROR', 'User upsert did not return a row.')
  return mapUser(row)
}

export async function createSession(
  db: D1Database,
  userId: string,
  options: { nowMs: number; userAgent?: string | null },
): Promise<{ token: string; expiresAt: string; idHash: string }> {
  const token = randomToken(32)
  const idHash = await sha256Hex(token)
  const createdAt = new Date(options.nowMs).toISOString()
  const expiresAt = new Date(options.nowMs + LIMITS.sessionTtlDays * 86_400_000).toISOString()
  const uaHash = options.userAgent ? (await sha256Hex(options.userAgent)).slice(0, 64) : null
  await db
    .prepare(
      `INSERT INTO sessions (id_hash, user_id, created_at, expires_at, last_seen_at, revoked_at, ua_hash)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(idHash, userId, createdAt, expiresAt, createdAt, uaHash)
    .run()
  return { token, expiresAt, idHash }
}

export async function revokeSessionByHash(
  db: D1Database,
  idHash: string,
  now: string,
): Promise<void> {
  await db
    .prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND revoked_at IS NULL')
    .bind(now, idHash)
    .run()
}

export async function getActiveMembership(
  db: D1Database,
  userId: string,
): Promise<ActiveMembership | null> {
  const row = await db
    .prepare(
      `SELECT hm.role AS member_role, hm.joined_at AS member_joined_at,
              h.id, h.name, h.timezone, h.currency, h.created_by, h.created_at, h.updated_at, h.deleted_at
       FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.user_id = ? AND hm.status = 'active' AND h.deleted_at IS NULL
       LIMIT 1`,
    )
    .bind(userId)
    .first<
      RawHouseholdRow & { member_role: string; member_joined_at: string }
    >()
  if (!row) return null
  const role = row.member_role === 'owner' ? 'owner' : 'member'
  return {
    role,
    joinedAt: row.member_joined_at,
    household: mapHousehold(row),
  }
}

export async function requireActiveMembershipMaybe(
  db: D1Database,
  householdId: string,
  userId: string,
): Promise<ActiveMembership | null> {
  const row = await db
    .prepare(
      `SELECT hm.role AS member_role, hm.joined_at AS member_joined_at,
              h.id, h.name, h.timezone, h.currency, h.created_by, h.created_at, h.updated_at, h.deleted_at
       FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.household_id = ? AND hm.user_id = ? AND hm.status = 'active' AND h.deleted_at IS NULL
       LIMIT 1`,
    )
    .bind(householdId, userId)
    .first<RawHouseholdRow & { member_role: string; member_joined_at: string }>()
  if (!row) return null
  return {
    role: row.member_role === 'owner' ? 'owner' : 'member',
    joinedAt: row.member_joined_at,
    household: mapHousehold(row),
  }
}

export async function listActiveMembers(
  db: D1Database,
  householdId: string,
): Promise<MemberSummary[]> {
  const result = await db
    .prepare(
      `SELECT hm.user_id, hm.role, hm.status, hm.joined_at, hm.left_at,
              u.name, u.email, u.avatar_url
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       WHERE hm.household_id = ? AND hm.status = 'active'
       ORDER BY CASE hm.role WHEN 'owner' THEN 0 ELSE 1 END, hm.joined_at, u.email`,
    )
    .bind(householdId)
    .all<{
      user_id: string
      role: string
      status: string
      joined_at: string
      left_at: string | null
      name: string
      email: string
      avatar_url: string | null
    }>()
  return result.results.map((row) => ({
    userId: row.user_id,
    name: row.name,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role === 'owner' ? 'owner' : 'member',
    status: row.status === 'left' ? 'left' : row.status === 'removed' ? 'removed' : 'active',
    joinedAt: row.joined_at,
    leftAt: row.left_at,
  }))
}

export async function resolveSession(
  db: D1Database,
  token: string | null,
  nowMs: number,
): Promise<SessionResolution> {
  if (!token) return { ok: false, reason: 'missing' }
  const idHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `SELECT s.id_hash AS session_id_hash, s.expires_at AS session_expires_at,
              s.revoked_at AS session_revoked_at, s.last_seen_at AS session_last_seen_at,
              u.id, u.oidc_issuer, u.oidc_sub, u.email, u.name, u.avatar_url,
              u.locale, u.theme, u.created_at, u.updated_at, u.deleted_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id_hash = ?
       LIMIT 1`,
    )
    .bind(idHash)
    .first<
      RawUserRow & {
        session_id_hash: string
        session_expires_at: string
        session_revoked_at: string | null
        session_last_seen_at: string
      }
    >()
  if (!row) return { ok: false, reason: 'invalid' }
  if (row.session_revoked_at) return { ok: false, reason: 'revoked' }
  const now = new Date(nowMs).toISOString()
  if (row.session_expires_at <= now) return { ok: false, reason: 'expired' }
  if (row.deleted_at) return { ok: false, reason: 'invalid' }

  // Touch last_seen_at at most every 15 minutes to avoid a write per request.
  const lastSeenMs = Date.parse(row.session_last_seen_at)
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > 15 * 60 * 1000) {
    await db
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?')
      .bind(now, idHash)
      .run()
  }

  const user = mapUser(row)
  const membership = await getActiveMembership(db, user.id)
  return {
    ok: true,
    auth: {
      user,
      sessionIdHash: idHash,
      sessionExpiresAt: row.session_expires_at,
      membership,
    },
  }
}

export async function getSessionUserById(
  db: D1Database,
  userId: string,
): Promise<UserRow | null> {
  const row = await db
    .prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1')
    .bind(userId)
    .first<RawUserRow>()
  return row ? mapUser(row) : null
}

export function buildMembershipSummary(membership: ActiveMembership): MembershipSummary {
  return {
    householdId: membership.household.id,
    role: membership.role,
    joinedAt: membership.joinedAt,
    household: {
      id: membership.household.id,
      name: membership.household.name,
      timezone: membership.household.timezone,
      currency: membership.household.currency,
      createdBy: membership.household.createdBy,
      createdAt: membership.household.createdAt,
    },
  }
}

export async function getMe(db: D1Database, userId: string): Promise<MeResponse> {
  const user = await getSessionUserById(db, userId)
  if (!user) throw new AppError('UNAUTHENTICATED', 'User session no longer exists.')
  const membership = await getActiveMembership(db, userId)
  const members = membership ? await listActiveMembers(db, membership.household.id) : []
  let previousMembership: MeResponse['previousMembership'] = null
  if (!membership) {
    const previous = await db
      .prepare(
        `SELECT hm.household_id, hm.status, hm.left_at, h.name AS household_name
         FROM household_members hm
         JOIN households h ON h.id = hm.household_id
         WHERE hm.user_id = ? AND hm.status <> 'active'
         ORDER BY COALESCE(hm.left_at, hm.joined_at) DESC
         LIMIT 1`,
      )
      .bind(userId)
      .first<{
        household_id: string
        status: string
        left_at: string | null
        household_name: string
      }>()
    if (previous) {
      previousMembership = {
        householdId: previous.household_id,
        householdName: previous.household_name,
        status: previous.status === 'left' ? 'left' : 'removed',
        leftAt: previous.left_at,
      }
    }
  }
  return {
    user: toSessionUser(user) as SessionUser,
    membership: membership ? buildMembershipSummary(membership) : null,
    members,
    previousMembership,
  }
}

export async function updateUserProfile(
  db: D1Database,
  userId: string,
  rawInput: ProfileUpdateInput,
  now: string,
): Promise<SessionUser> {
  const input = parseInput(profileUpdateSchema, rawInput, 'profile')
  const row = await db
    .prepare(
      `UPDATE users
       SET name = COALESCE(?, name), locale = COALESCE(?, locale), theme = COALESCE(?, theme), updated_at = ?
       WHERE id = ? AND deleted_at IS NULL
       RETURNING *`,
    )
    .bind(input.name ?? null, input.locale ?? null, input.theme ?? null, now, userId)
    .first<RawUserRow>()
  if (!row) throw new AppError('NOT_FOUND', 'User was not found.')
  return toSessionUser(mapUser(row)) as SessionUser
}
