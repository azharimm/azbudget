import { cx } from '@/lib/cx'

type IconSize = 'sm' | 'lg'

interface IconProps {
  /** Lucide icon name without the `i-` prefix, e.g. `layout-dashboard`. */
  name: string
  size?: IconSize
  className?: string
}

/**
 * Uses the sprite generated from the Lucide icons copied from Leon's mockup
 * (`public/icons/*.svg` -> `public/icons/sprite.svg`, built by `bun run icons:build`).
 */
export function Icon({ name, size, className }: IconProps) {
  return (
    <svg className={cx('ic', size, className)} aria-hidden="true">
      <use href={`/icons/sprite.svg#i-${name}`} />
    </svg>
  )
}
