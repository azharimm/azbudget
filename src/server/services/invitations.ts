/**
 * Private, single-use household invitations (FR-01).
 *
 * Only the SHA-256 hash of an invitation token is stored. Raw tokens are
 * returned once at creation time and never logged. Acceptance is guarded in a
 * single D1 batch by invitation state, one-active-household-per-user, and the
 * two-member household limit (also enforced by SQLite triggers).
 */
import { LIMITS } from '../../shared/constants'
import { AppError } from '../../shared/errors'
import {
  INVITATION_TTL_HOURS,
  invitationAcceptSchema,
  invitationCreateSchema,
  invitationPreviewSchema,
  type InvitationAcceptInput,
  type InvitationAcceptResponse,
  type InvitationCreateInput,
  type InvitationPreviewResponse,
  type InvitationStatus,
  type InvitationSummary,
} from '../../shared/auth'
import { randomToken, sha256Hex } from '../auth/crypto'
import { changesAt, newId, parseInput, runBatch } from './helpers'

interface RawInvitationRow {
  id: string
  household_id: string
  token_hash: string
  email: string | null
  created_by: string
  expires_at: string
  accepted_at: string | null
  accepted_by: string | null
  revoked_at: string | null
  created_at: string
}

interface RawInvitationWithContext extends RawInvitationRow {
  household_name: string
  household_timezone: string
  household_currency: string
  household_deleted_at: string | null
  inviter_name: string
  inviter_email: string
}

function invitationStatus(row: RawInvitationRow, nowIso: string): InvitationStatus {
  if (row.accepted_at) return 'used'
  if (row.revoked_at) return 'revoked'
  if (row.expires_at <= nowIso) return 'expired'
  return 'active'
}

function mapInvitation(row: RawInvitationRow, nowIso: string): InvitationSummary {
  return {
    id: row.id,
    email: row.email,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    acceptedBy: row.accepted_by,
    revokedAt: row.revoked_at,
    status: invitationStatus(row, nowIso),
  }
}

export interface NewInvitationRecord {
  id: string
  token: string
  tokenHash: string
  createdAt: string
  expiresAt: string
}

export async function createInvitationRecord(nowMs: number): Promise<NewInvitationRecord> {
  const token = randomToken(24)
  return {
    id: newId(),
    token,
    tokenHash: await sha256Hex(token),
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + INVITATION_TTL_HOURS * 3_600_000).toISOString(),
  }
}

export async function requireOwner(
  db: D1Database,
  householdId: string,
  actorUserId: string,
): Promise<void> {
  const member = await db
    .prepare(
      `SELECT hm.role FROM household_members hm
       JOIN households h ON h.id = hm.household_id
       WHERE hm.household_id = ? AND hm.user_id = ? AND hm.status = 'active' AND h.deleted_at IS NULL
       LIMIT 1`,
    )
    .bind(householdId, actorUserId)
    .first<{ role: string }>()
  if (!member) throw new AppError('FORBIDDEN', 'Only active household members can manage invitations.')
  if (member.role !== 'owner') {
    throw new AppError('FORBIDDEN', 'Only the household owner can manage invitations.')
  }
}

export async function countActiveMembers(db: D1Database, householdId: string): Promise<number> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS total FROM household_members WHERE household_id = ? AND status = 'active'",
    )
    .bind(householdId)
    .first<{ total: number }>()
  return Number(row?.total ?? 0)
}

export async function createInvitation(
  db: D1Database,
  input: {
    householdId: string
    actorUserId: string
    rawInput: InvitationCreateInput
    nowMs: number
  },
): Promise<{ invitation: InvitationSummary; token: string; expiresAt: string }> {
  const parsed = parseInput(invitationCreateSchema, input.rawInput ?? {}, 'invitation create')
  await requireOwner(db, input.householdId, input.actorUserId)
  const activeCount = await countActiveMembers(db, input.householdId)
  if (activeCount >= LIMITS.maxHouseholdMembers) {
    throw new AppError('HOUSEHOLD_FULL', 'Household already has two active members.', {
      activeMembers: activeCount,
    })
  }
  const record = await createInvitationRecord(input.nowMs)
  const nowIso = new Date(input.nowMs).toISOString()
  const email = parsed.email ?? null
  const auditId = newId()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO invitations (id, household_id, token_hash, email, created_by, expires_at,
           accepted_at, accepted_by, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
      )
      .bind(
        record.id,
        input.householdId,
        record.tokenHash,
        email,
        input.actorUserId,
        record.expiresAt,
        record.createdAt,
      ),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         VALUES (?, ?, ?, 'invitation.create', 'invitation', ?, NULL, ?, ?, NULL)`,
      )
      .bind(
        auditId,
        input.householdId,
        input.actorUserId,
        record.id,
        JSON.stringify({ email, expiresAt: record.expiresAt }),
        nowIso,
      ),
  ]
  await runBatch(db, statements)
  return {
    invitation: {
      id: record.id,
      email,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      acceptedAt: null,
      acceptedBy: null,
      revokedAt: null,
      status: 'active',
    },
    token: record.token,
    expiresAt: record.expiresAt,
  }
}

export async function listInvitations(
  db: D1Database,
  input: { householdId: string; actorUserId: string; nowMs: number },
): Promise<InvitationSummary[]> {
  await requireOwner(db, input.householdId, input.actorUserId)
  const result = await db
    .prepare(
      `SELECT id, household_id, token_hash, email, created_by, expires_at, accepted_at,
              accepted_by, revoked_at, created_at
       FROM invitations
       WHERE household_id = ?
       ORDER BY created_at DESC, id DESC`,
    )
    .bind(input.householdId)
    .all<RawInvitationRow>()
  const nowIso = new Date(input.nowMs).toISOString()
  return result.results.map((row) => mapInvitation(row, nowIso))
}

export async function revokeInvitation(
  db: D1Database,
  input: { householdId: string; actorUserId: string; invitationId: string; nowMs: number },
): Promise<InvitationSummary> {
  await requireOwner(db, input.householdId, input.actorUserId)
  const row = await db
    .prepare(
      `SELECT id, household_id, token_hash, email, created_by, expires_at, accepted_at,
              accepted_by, revoked_at, created_at
       FROM invitations
       WHERE id = ? AND household_id = ?
       LIMIT 1`,
    )
    .bind(input.invitationId, input.householdId)
    .first<RawInvitationRow>()
  if (!row) throw new AppError('NOT_FOUND', 'Invitation was not found.')
  if (row.accepted_at) {
    throw new AppError('INVITE_USED', 'Invitation has already been accepted.', {
      invitationId: row.id,
    })
  }
  const nowIso = new Date(input.nowMs).toISOString()
  if (row.revoked_at) return mapInvitation(row, nowIso)

  const auditId = newId()
  await runBatch(db, [
    db
      .prepare(
        `UPDATE invitations
         SET revoked_at = ?
         WHERE id = ? AND household_id = ? AND accepted_at IS NULL AND revoked_at IS NULL`,
      )
      .bind(nowIso, row.id, input.householdId),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'invitation.revoke', 'invitation', ?, ?, ?, ?, NULL
         WHERE EXISTS (SELECT 1 FROM invitations WHERE id = ? AND household_id = ? AND revoked_at IS NOT NULL)`,
      )
      .bind(
        auditId,
        input.householdId,
        input.actorUserId,
        row.id,
        JSON.stringify({ revokedAt: null }),
        JSON.stringify({ revokedAt: nowIso }),
        nowIso,
        row.id,
        input.householdId,
      ),
  ])
  return mapInvitation({ ...row, revoked_at: nowIso }, nowIso)
}

function assertInvitationUsable(row: RawInvitationWithContext, nowIso: string): void {
  if (row.accepted_at) {
    throw new AppError('INVITE_USED', 'Invitation has already been used.', {
      invitationId: row.id,
    })
  }
  if (row.revoked_at) {
    throw new AppError('INVITE_REVOKED', 'Invitation was revoked by the household owner.', {
      invitationId: row.id,
    })
  }
  if (row.expires_at <= nowIso) {
    throw new AppError('INVITE_EXPIRED', 'Invitation has expired.', {
      invitationId: row.id,
      expiresAt: row.expires_at,
    })
  }
  if (row.household_deleted_at) {
    throw new AppError('NOT_FOUND', 'Invitation is no longer available.')
  }
}

async function findInvitationByTokenHash(
  db: D1Database,
  tokenHash: string,
): Promise<RawInvitationWithContext | null> {
  return db
    .prepare(
      `SELECT i.id, i.household_id, i.token_hash, i.email, i.created_by, i.expires_at,
              i.accepted_at, i.accepted_by, i.revoked_at, i.created_at,
              h.name AS household_name, h.timezone AS household_timezone,
              h.currency AS household_currency, h.deleted_at AS household_deleted_at,
              u.name AS inviter_name, u.email AS inviter_email
       FROM invitations i
       JOIN households h ON h.id = i.household_id
       JOIN users u ON u.id = i.created_by
       WHERE i.token_hash = ?
       LIMIT 1`,
    )
    .bind(tokenHash)
    .first<RawInvitationWithContext>()
}

export async function previewInvitation(
  db: D1Database,
  rawInput: { token: string },
  nowMs: number,
): Promise<InvitationPreviewResponse> {
  const { token } = parseInput(invitationPreviewSchema, rawInput, 'invitation preview')
  const row = await findInvitationByTokenHash(db, await sha256Hex(token))
  if (!row) throw new AppError('NOT_FOUND', 'Invitation was not found.')
  const nowIso = new Date(nowMs).toISOString()
  assertInvitationUsable(row, nowIso)
  if ((await countActiveMembers(db, row.household_id)) >= LIMITS.maxHouseholdMembers) {
    throw new AppError('HOUSEHOLD_FULL', 'Household already has two active members.')
  }
  return {
    householdName: row.household_name,
    inviterName: row.inviter_name,
    inviterEmail: row.inviter_email,
    timezone: row.household_timezone,
    currency: row.household_currency,
    expiresAt: row.expires_at,
    expiresInHours: Math.max(0, Math.ceil((Date.parse(row.expires_at) - nowMs) / 3_600_000)),
  }
}

export async function acceptInvitation(
  db: D1Database,
  input: {
    rawInput: InvitationAcceptInput
    userId: string
    userEmail: string
    nowMs: number
  },
): Promise<InvitationAcceptResponse> {
  const parsed = parseInput(invitationAcceptSchema, input.rawInput, 'invitation accept')
  const tokenHash = await sha256Hex(parsed.token)
  const row = await findInvitationByTokenHash(db, tokenHash)
  if (!row) throw new AppError('NOT_FOUND', 'Invitation was not found.')
  const nowIso = new Date(input.nowMs).toISOString()
  assertInvitationUsable(row, nowIso)
  if (row.email && row.email.toLowerCase() !== input.userEmail.toLowerCase()) {
    throw new AppError('FORBIDDEN', 'This invitation belongs to a different email address.')
  }
  if ((await countActiveMembers(db, row.household_id)) >= LIMITS.maxHouseholdMembers) {
    throw new AppError('HOUSEHOLD_FULL', 'Household already has two active members.')
  }

  const existingMember = await db
    .prepare(
      "SELECT household_id FROM household_members WHERE user_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(input.userId)
    .first<{ household_id: string }>()
  if (existingMember) {
    if (existingMember.household_id === row.household_id) {
      throw new AppError('CONFLICT', 'This account is already an active member of this household.')
    }
    throw new AppError(
      'CONFLICT',
      'This account already belongs to another active household. One account can join one active household.',
    )
  }

  const auditId = newId()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO household_members (household_id, user_id, role, status, joined_at, left_at)
         SELECT ?, ?, 'member', 'active', ?, NULL
         WHERE NOT EXISTS (SELECT 1 FROM household_members WHERE user_id = ? AND status = 'active')
           AND (SELECT COUNT(*) FROM household_members WHERE household_id = ? AND status = 'active') < ?
           AND EXISTS (
             SELECT 1 FROM invitations
             WHERE id = ? AND household_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
           )
         ON CONFLICT(household_id, user_id) DO UPDATE SET
           role = 'member', status = 'active', joined_at = excluded.joined_at, left_at = NULL
         WHERE household_members.status <> 'active'`,
      )
      .bind(
        row.household_id,
        input.userId,
        nowIso,
        input.userId,
        row.household_id,
        LIMITS.maxHouseholdMembers,
        row.id,
        row.household_id,
        nowIso,
      ),
    db
      .prepare(
        `UPDATE invitations
         SET accepted_at = ?, accepted_by = ?
         WHERE id = ? AND household_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
           AND EXISTS (
             SELECT 1 FROM household_members
             WHERE household_id = ? AND user_id = ? AND status = 'active'
           )`,
      )
      .bind(nowIso, input.userId, row.id, row.household_id, nowIso, row.household_id, input.userId),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'membership.join', 'household_member', ?, NULL, ?, ?, NULL
         WHERE EXISTS (SELECT 1 FROM invitations WHERE id = ? AND accepted_by = ? AND accepted_at = ?)`,
      )
      .bind(
        auditId,
        row.household_id,
        input.userId,
        `${row.household_id}:${input.userId}`,
        JSON.stringify({ userId: input.userId, role: 'member', invitationId: row.id }),
        nowIso,
        row.id,
        input.userId,
        nowIso,
      ),
  ]

  const results = await runBatch(db, statements)
  if (changesAt(results, 0) === 0) {
    // Something changed between our pre-check and the guarded batch: re-read
    // state to return the most accurate error code.
    const fresh = await findInvitationByTokenHash(db, tokenHash)
    if (!fresh) throw new AppError('NOT_FOUND', 'Invitation was not found.')
    assertInvitationUsable(fresh, nowIso)
    if ((await countActiveMembers(db, row.household_id)) >= LIMITS.maxHouseholdMembers) {
      throw new AppError('HOUSEHOLD_FULL', 'Household already has two active members.')
    }
    const freshMembership = await db
      .prepare(
        "SELECT household_id FROM household_members WHERE user_id = ? AND status = 'active' LIMIT 1",
      )
      .bind(input.userId)
      .first<{ household_id: string }>()
    if (freshMembership) {
      throw new AppError('CONFLICT', 'This account already belongs to an active household.')
    }
    throw new AppError('CONFLICT', 'Invitation could not be accepted. Please try again.')
  }

  return {
    householdId: row.household_id,
    role: 'member',
    joinedAt: nowIso,
  }
}

export async function removeMember(
  db: D1Database,
  input: {
    householdId: string
    actorUserId: string
    memberUserId: string
    nowMs: number
  },
): Promise<{ ok: true }> {
  await requireOwner(db, input.householdId, input.actorUserId)
  if (input.memberUserId === input.actorUserId) {
    throw new AppError('VALIDATION_ERROR', 'The household owner cannot remove themselves.')
  }
  const target = await db
    .prepare(
      `SELECT user_id, role, status FROM household_members
       WHERE household_id = ? AND user_id = ? AND status = 'active'
       LIMIT 1`,
    )
    .bind(input.householdId, input.memberUserId)
    .first<{ user_id: string; role: string; status: string }>()
  if (!target) throw new AppError('NOT_FOUND', 'Household member was not found.')
  if (target.role === 'owner') {
    throw new AppError('FORBIDDEN', 'The household owner cannot be removed.')
  }
  const nowIso = new Date(input.nowMs).toISOString()
  const auditId = newId()
  await runBatch(db, [
    db
      .prepare(
        `UPDATE household_members
         SET status = 'removed', left_at = ?
         WHERE household_id = ? AND user_id = ? AND status = 'active' AND role <> 'owner'`,
      )
      .bind(nowIso, input.householdId, input.memberUserId),
    db
      .prepare(
        `INSERT INTO audit_events (id, household_id, actor_user_id, action, entity_type, entity_id,
           before_json, after_json, created_at, operation_id)
         SELECT ?, ?, ?, 'membership.remove', 'household_member', ?, ?, ?, ?, NULL
         WHERE EXISTS (
           SELECT 1 FROM household_members WHERE household_id = ? AND user_id = ? AND status = 'removed'
         )`,
      )
      .bind(
        auditId,
        input.householdId,
        input.actorUserId,
        `${input.householdId}:${input.memberUserId}`,
        JSON.stringify({ status: 'active' }),
        JSON.stringify({ status: 'removed', leftAt: nowIso }),
        nowIso,
        input.householdId,
        input.memberUserId,
      ),
  ])
  return { ok: true }
}
