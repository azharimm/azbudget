import { cx } from '@/lib/cx'

type IconSize = 'xs' | 's' | 'sm' | 'l' | 'lg'

interface IconProps {
  /** Lucide icon name without the `i-` prefix, e.g. `house`. */
  name: string
  size?: IconSize
  className?: string
}

const SIZE_CLASS: Record<IconSize, string> = {
  xs: 'xs',
  s: 's',
  sm: 's',
  l: 'l',
  lg: 'l',
}

/**
 * Uses the sprite generated from the Lucide icons in `public/icons/*.svg`
 * (`bun run icons:build`).
 */
export function Icon({ name, size, className }: IconProps) {
  return (
    <svg className={cx('ic', size ? SIZE_CLASS[size] : undefined, className)} aria-hidden="true">
      <use href={`/icons/sprite.svg#i-${name}`} />
    </svg>
  )
}
