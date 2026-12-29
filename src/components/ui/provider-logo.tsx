import { Icon } from '@/components/icon'
import { cx } from '@/lib/cx'
import { findProvider, type AccountCategory } from '@/lib/providers'

interface ProviderLogoProps {
  providerId?: string | null
  category?: AccountCategory
  size?: 'xs2' | 'sm2' | 'big2' | 'grid'
  className?: string
}

const CATEGORY_ICON: Record<AccountCategory, string> = {
  bank: 'landmark',
  investment: 'trending-up',
  cash: 'banknote',
  ewallet: 'smartphone',
}

export function ProviderLogo({
  providerId,
  category = 'bank',
  size,
  className,
}: ProviderLogoProps) {
  const provider = findProvider(providerId)

  if (provider?.file) {
    const height = size === 'grid' ? 26 : size === 'big2' ? 24 : size === 'sm2' ? 16 : size === 'xs2' ? 14 : 20
    const width = provider.ratio ? Math.round(height * provider.ratio) : undefined
    return (
      <span className={cx('lg', size, className)} aria-hidden="true">
        <img
          src={provider.file}
          alt=""
          style={width ? { height, width } : { height }}
        />
      </span>
    )
  }

  if (providerId === 'emas') {
    return (
      <span className={cx('lg gen a', size, className)} aria-hidden="true">
        <Icon name="coins" />
      </span>
    )
  }

  const iconName = CATEGORY_ICON[category] ?? 'landmark'
  const tone = category === 'cash' ? 'g' : category === 'investment' ? 'a' : undefined

  return (
    <span className={cx('lg gen', tone, size, className)} aria-hidden="true">
      <Icon name={iconName} />
    </span>
  )
}
