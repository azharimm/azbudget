/** Two-letter avatar initials from a display name or email. */
export function initialsOf(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
  if (parts.length === 0) return 'AZ'
  const letters = parts.slice(0, 2).map((part) => Array.from(part)[0] ?? '')
  return letters.join('').toUpperCase() || 'AZ'
}

const MEMBER_ROLE_LABEL: Record<string, string> = {
  owner: 'Pembuat ruang',
  member: 'Pasangan',
}

export function memberRoleLabel(role: string): string {
  return MEMBER_ROLE_LABEL[role] ?? role
}
