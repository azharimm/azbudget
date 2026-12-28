/**
 * Phase 1 atomic services. Each public function validates its input with the
 * shared Zod contract, checks idempotency by `(householdId, operationId)`, and
 * writes all effects in one D1 `batch()` transaction.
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
