/**
 * Phase 2 identity, invitation, onboarding and settings contracts shared by
 * the Worker API and the React client.
 */
import { z } from 'zod'
import { THEMES } from './constants'
import {
  accountTypeSchema,
  amountSchema,
  dateSchema,
  emailSchema,
  itemKindSchema,
  itemModeSchema,
  monthSchema,
  nameSchema,
  nonNegativeAmountSchema,
  noteSchema,
  timezoneSchema,
} from './schemas'

export const SESSION_COOKIE = 'azbudget_session'
export const OAUTH_STATE_TTL_SECONDS = 10 * 60
export const OAUTH_JWKS_TTL_SECONDS = 60 * 60
export const INVITATION_TTL_HOURS = 48

export const OAUTH_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const
export const DEFAULT_GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
export const DEFAULT_GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
export const DEFAULT_GOOGLE_JWKS_ENDPOINT = 'https://www.googleapis.com/oauth2/v3/certs'

export const invitationTokenSchema = z
  .string()
  .trim()
  .min(20, 'Token undangan tidak valid')
  .max(128, 'Token undangan tidak valid')
  .regex(/^[A-Za-z0-9_-]+$/, 'Token undangan tidak valid')

export const invitationCreateSchema = z.object({
  email: emailSchema.nullable().optional(),
})
export type InvitationCreateInput = z.input<typeof invitationCreateSchema>

export const invitationAcceptSchema = z.object({
  token: invitationTokenSchema,
})
export type InvitationAcceptInput = z.input<typeof invitationAcceptSchema>

export const invitationPreviewSchema = z.object({
  token: invitationTokenSchema,
})

export const profileUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    locale: z.enum(['id', 'en']).optional(),
    theme: z.enum(THEMES).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Minimal satu preferensi harus diisi',
  })
export type ProfileUpdateInput = z.input<typeof profileUpdateSchema>

export const householdUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    timezone: timezoneSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.timezone !== undefined, {
    message: 'Minimal satu isian ruang keluarga harus diisi',
  })
export type HouseholdUpdateInput = z.input<typeof householdUpdateSchema>

export const onboardingAccountSchema = z
  .object({
    name: nameSchema,
    type: accountTypeSchema,
    providerId: z.string().trim().min(1).max(40).nullable().optional(),
    providerName: z.string().trim().min(1).max(80).nullable().optional(),
    isDedicatedPocket: z.boolean().optional(),
    owner: z.enum(['self', 'joint']).default('joint'),
    openingBalance: nonNegativeAmountSchema,
    openingDate: dateSchema,
  })
  .refine((value) => !(value.isDedicatedPocket && value.type === 'investment'), {
    message: 'Rekening investasi tidak dapat dijadikan kantong khusus',
    path: ['isDedicatedPocket'],
  })
export type OnboardingAccountInput = z.input<typeof onboardingAccountSchema>

export const onboardingBudgetItemSchema = z.object({
  name: nameSchema,
  kind: itemKindSchema,
  owner: z.enum(['self', 'joint']).default('joint'),
  plannedAmount: amountSchema,
  note: noteSchema.nullable().optional(),
  mode: itemModeSchema.nullable().optional(),
  pocketAccountIndex: z.number().int().min(0).max(11).nullable().optional(),
  goalIndex: z.number().int().min(0).max(19).nullable().optional(),
})
export type OnboardingBudgetItemInput = z.input<typeof onboardingBudgetItemSchema>

export const onboardingGoalSchema = z.object({
  name: nameSchema,
  targetAmount: amountSchema.nullable().optional(),
  accountIndex: z.number().int().min(0).max(11).nullable().optional(),
  initialAllocation: nonNegativeAmountSchema.default(0),
})
export type OnboardingGoalInput = z.input<typeof onboardingGoalSchema>

export const onboardingInviteSchema = z.object({
  email: emailSchema.nullable().optional(),
})

export const onboardingInputSchema = z
  .object({
    householdName: nameSchema,
    timezone: timezoneSchema,
    month: monthSchema.optional(),
    accounts: z.array(onboardingAccountSchema).min(1, 'Minimal satu rekening diperlukan').max(12),
    budgetItems: z.array(onboardingBudgetItemSchema).max(50).default([]),
    goals: z.array(onboardingGoalSchema).max(20).default([]),
    invite: onboardingInviteSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    value.budgetItems.forEach((item, index) => {
      if (item.kind === 'goal_deposit') {
        if (item.goalIndex === null || item.goalIndex === undefined || item.goalIndex >= value.goals.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['budgetItems', index, 'goalIndex'],
            message: 'Pos setoran tujuan harus memilih tujuan yang valid',
          })
        }
        if (item.mode !== null && item.mode !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['budgetItems', index, 'mode'],
            message: 'Pos setoran tujuan tidak memakai mode pemakaian',
          })
        }
        if (item.pocketAccountIndex !== null && item.pocketAccountIndex !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['budgetItems', index, 'pocketAccountIndex'],
            message: 'Pos setoran tujuan tidak memakai kantong',
          })
        }
        return
      }

      if (item.goalIndex !== null && item.goalIndex !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['budgetItems', index, 'goalIndex'],
          message: 'Hanya pos setoran tujuan yang boleh terhubung ke tujuan',
        })
      }
      if (item.mode === null || item.mode === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['budgetItems', index, 'mode'],
          message: 'Mode pemakaian wajib dipilih untuk pos konsumsi',
        })
        return
      }
      if (item.mode === 'summary_pocket') {
        if (item.pocketAccountIndex === null || item.pocketAccountIndex === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['budgetItems', index, 'pocketAccountIndex'],
            message: 'Mode sisa kantong wajib memilih rekening kantong',
          })
          return
        }
        const pocket = value.accounts[item.pocketAccountIndex]
        if (!pocket || !pocket.isDedicatedPocket || pocket.type === 'investment') {
          ctx.addIssue({
            code: 'custom',
            path: ['budgetItems', index, 'pocketAccountIndex'],
            message: 'Rekening kantong harus ditandai sebagai kantong khusus',
          })
        }
      } else if (item.pocketAccountIndex !== null && item.pocketAccountIndex !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['budgetItems', index, 'pocketAccountIndex'],
          message: 'Kantong hanya dipakai untuk mode sisa kantong',
        })
      }
    })

    const allocatedByAccount = new Map<number, number>()
    value.goals.forEach((goal, index) => {
      const allocation = goal.initialAllocation ?? 0
      if (allocation > 0) {
        if (goal.accountIndex === null || goal.accountIndex === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['goals', index, 'accountIndex'],
            message: 'Alokasi awal memerlukan rekening penyimpan dana',
          })
          return
        }
        const account = value.accounts[goal.accountIndex]
        if (!account) {
          ctx.addIssue({
            code: 'custom',
            path: ['goals', index, 'accountIndex'],
            message: 'Rekening penyimpan dana tidak ditemukan',
          })
          return
        }
        const nextTotal = (allocatedByAccount.get(goal.accountIndex) ?? 0) + allocation
        allocatedByAccount.set(goal.accountIndex, nextTotal)
        if (nextTotal > account.openingBalance) {
          ctx.addIssue({
            code: 'custom',
            path: ['goals', index, 'initialAllocation'],
            message: 'Total alokasi tujuan melebihi saldo rekening',
          })
        }
      }
    })
  })
export type OnboardingInput = z.input<typeof onboardingInputSchema>
export type OnboardingInputParsed = z.output<typeof onboardingInputSchema>

// ---------------------------------------------------------------------------
// API response contracts
// ---------------------------------------------------------------------------

export type ThemeValue = (typeof THEMES)[number]

export interface SessionUser {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  locale: string
  theme: string
}

export interface HouseholdSummary {
  id: string
  name: string
  timezone: string
  currency: string
  createdBy: string
  createdAt: string
}

export interface MemberSummary {
  userId: string
  name: string
  email: string
  avatarUrl: string | null
  role: 'owner' | 'member'
  status: 'active' | 'left' | 'removed'
  joinedAt: string
  leftAt: string | null
}

export interface MembershipSummary {
  householdId: string
  role: 'owner' | 'member'
  joinedAt: string
  household: HouseholdSummary
}

export interface PreviousMembershipSummary {
  householdId: string
  householdName: string
  status: 'left' | 'removed'
  leftAt: string | null
}

export interface MeResponse {
  user: SessionUser
  membership: MembershipSummary | null
  members: MemberSummary[]
  /** Set when the signed-in user previously lost access to a household. */
  previousMembership: PreviousMembershipSummary | null
}

export type InvitationStatus = 'active' | 'expired' | 'used' | 'revoked'

export interface InvitationSummary {
  id: string
  email: string | null
  createdAt: string
  expiresAt: string
  acceptedAt: string | null
  acceptedBy: string | null
  revokedAt: string | null
  status: InvitationStatus
}

export interface InvitationCreatedResponse {
  invitation: InvitationSummary
  url: string
}

export interface InvitationPreviewResponse {
  householdName: string
  inviterName: string
  inviterEmail: string
  timezone: string
  currency: string
  expiresAt: string
  expiresInHours: number
}

export interface InvitationAcceptResponse {
  householdId: string
  role: 'member'
  joinedAt: string
}

export interface OverviewAccount {
  id: string
  name: string
  type: 'bank' | 'investment' | 'cash' | 'ewallet'
  providerId: string | null
  providerName: string | null
  isDedicatedPocket: boolean
  ownerUserId: string | null
  openingBalance: number
  openingDate: string
  cachedBalance: number
  status: 'active' | 'archived'
}

export interface OverviewBudgetItem {
  id: string
  name: string
  kind: 'expense' | 'allowance' | 'goal_deposit'
  ownerUserId: string | null
  plannedAmount: number
  mode: 'detail' | 'summary_total' | 'summary_pocket' | null
  pocketAccountId: string | null
  goalId: string | null
  note: string | null
  sortOrder: number
}

export interface OverviewGoal {
  id: string
  name: string
  targetAmount: number | null
  status: 'active' | 'completed' | 'archived'
  allocatedAmount: number
}

export interface HouseholdOverview {
  household: HouseholdSummary
  members: MemberSummary[]
  accounts: OverviewAccount[]
  budget: {
    periodId: string
    month: string
    status: 'draft' | 'active' | 'closed'
    items: OverviewBudgetItem[]
  } | null
  goals: OverviewGoal[]
}

export interface OnboardingResponse {
  householdId: string
  month: string
  overview: HouseholdOverview
  invitation: { url: string; expiresAt: string } | null
}

export interface FinancialEventDetail {
  id: string
  kind: string
  status: string
  occurredOn: string
  description: string | null
  note: string | null
  budgetItemId: string | null
  createdAt: string
  createdBy: string
  entries: Array<{
    id: string
    accountId: string
    delta: number
  }>
}
