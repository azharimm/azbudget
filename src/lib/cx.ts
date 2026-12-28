/** Joins truthy class names; the app sticks to Leon's plain CSS classes. */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}
