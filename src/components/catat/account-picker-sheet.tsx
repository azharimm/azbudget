import { Icon } from '@/components/icon'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { ProviderLogo } from '@/components/ui/provider-logo'
import { cx } from '@/lib/cx'
import { ACCOUNT_CATEGORIES, findProvider, type AccountCategory } from '@/lib/providers'
import { formatRupiah } from '@/shared/format'

export interface PickerAccount {
  id: string
  name: string
  type: AccountCategory
  providerId?: string | null
  providerName?: string | null
  balance: number | null
  isDedicatedPocket?: boolean
  status?: string
}

interface AccountPickerSheetProps {
  open: boolean
  title?: string
  accounts: PickerAccount[]
  selectedId: string
  disallowDedicatedPocket?: boolean
  excludeAccountId?: string | null
  allowAll?: boolean
  allLabel?: string
  onSelect: (accountId: string) => void
  onClose: () => void
}

export function AccountPickerSheet({
  open,
  title = 'Pilih rekening',
  accounts,
  selectedId,
  disallowDedicatedPocket = false,
  excludeAccountId = null,
  allowAll = false,
  allLabel = 'Semua rekening',
  onSelect,
  onClose,
}: AccountPickerSheetProps) {
  const activeAccounts = accounts.filter(
    (account) => (account.status ?? 'active') === 'active' && account.id !== excludeAccountId,
  )

  const lockedPocketNames = disallowDedicatedPocket
    ? activeAccounts.filter((account) => account.isDedicatedPocket).map((account) => account.name)
    : []

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={title}
      testId="sheet-pilih-rekening"
      actions={
        <button type="button" className="btn sec2" onClick={onClose}>
          Batal
        </button>
      }
    >
      {allowAll ? (
        <button
          type="button"
          className={cx('choice', selectedId === '' && 'sel')}
          role="radio"
          aria-checked={selectedId === ''}
          onClick={() => {
            onSelect('')
            onClose()
          }}
        >
          <span className="lg gen" aria-hidden="true">
            <Icon name="wallet" />
          </span>
          <div className="grow">
            <div className="rt">{allLabel}</div>
            <div className="rs">Tampilkan semua rekening</div>
          </div>
          <span className="rad" />
        </button>
      ) : null}

      {ACCOUNT_CATEGORIES.map((category) => {
        const group = activeAccounts.filter((account) => account.type === category.id)
        if (group.length === 0) return null
        return (
          <div key={category.id} className="col" style={{ gap: 8 }}>
            <span className="lbl">{category.label}</span>
            {group.map((account) => {
              const isSelected = account.id === selectedId
              const isDisabled = Boolean(disallowDedicatedPocket && account.isDedicatedPocket)
              const provider = findProvider(account.providerId)
              const providerLabel =
                account.providerName ?? provider?.name ?? (account.type === 'cash' ? null : category.label)
              const balanceText = account.balance !== null ? formatRupiah(account.balance) : 'Saldo —'
              const subtext = providerLabel ? `${providerLabel} · ${balanceText}` : balanceText

              return (
                <button
                  key={account.id}
                  type="button"
                  className={cx('choice', isSelected && 'sel', isDisabled && 'dis')}
                  role="radio"
                  aria-checked={isSelected}
                  aria-disabled={isDisabled}
                  disabled={isDisabled}
                  data-testid={`picker-account-${account.id}`}
                  onClick={() => {
                    if (isDisabled) return
                    onSelect(account.id)
                    onClose()
                  }}
                >
                  <ProviderLogo providerId={account.providerId} category={account.type} />
                  <div className="grow">
                    <div className="rt">{account.name}</div>
                    <div className="rs">{subtext}</div>
                  </div>
                  <span className="rad" />
                </button>
              )
            })}
          </div>
        )
      })}

      {lockedPocketNames.length > 0 ? (
        <p className="note">
          <Icon name="lock" size="s" />
          <span>
            {lockedPocketNames.join(', ')} tidak bisa dipilih karena dipakai pos ringkas.
          </span>
        </p>
      ) : null}
    </BottomSheet>
  )
}
