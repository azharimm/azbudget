/**
 * Atomic services. Each public function validates its input with the shared
 * Zod contract, enforces household scope, and writes all effects in one D1
 * `batch()` transaction. Phase 1 covers money rules; Phase 2 adds identity,
 * invitations, onboarding, and household settings.
 */
export * from './events'
export * from './transfer'
export * from './reports'
export * from './goals'
export * from './assets'
export * from './liabilities'
export * from './import'
export * from './pocket-inference'
export * from './pocket-review'
export * from './auth'
export * from './invitations'
export * from './onboarding'
export * from './household'
export * from './budget'
export * from './event-edit'
export * from './summary-preview'
export * from './history'
export * from './accounts'
export * from './goal-management'
export * from './manual-wealth'
export * from './phase4-workspace'
export * from './audit'
export * from './sync'
export * from './backup'
