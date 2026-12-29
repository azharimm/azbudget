import { Link, useRouterState } from '@tanstack/react-router'
import { useState } from 'react'
import { Icon } from '@/components/icon'
import { useSession } from '@/components/providers/session-provider'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { cx } from '@/lib/cx'
import { activeNavKey, MAIN_TABS, pageTitleForPath, SIDEBAR_EXTRA } from '@/lib/navigation'
import { initialsOf } from '@/lib/people'

export function AppSidebar({ onOpenCatat }: { onOpenCatat: () => void }) {
  const { me } = useSession()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState({
    select: (state) => state.location.search as { tab?: string; section?: string },
  })
  const activeKey = activeNavKey(pathname, search)

  const user = me?.user
  const householdName = me?.membership?.household.name ?? 'Ruang keluarga'
  const displayName = user?.name ?? 'Anggota'

  return (
    <nav className="side" aria-label="Navigasi utama">
      <Link className="brand" to="/">
        <img src="/brand/mark.svg" alt="" width={32} height={32} />
        <span>AzBudget</span>
      </Link>

      <button
        type="button"
        className="btn"
        onClick={onOpenCatat}
        data-testid="sidebar-catat-btn"
      >
        <Icon name="plus" />
        <span>Catat</span>
      </button>

      {MAIN_TABS.map((item) => (
        <Link
          key={item.key}
          className={cx('nv', activeKey === item.key && 'on')}
          to={item.to}
          aria-current={activeKey === item.key ? 'page' : undefined}
        >
          <Icon name={item.icon} />
          <span>{item.label}</span>
        </Link>
      ))}

      <hr className="sep" />

      {SIDEBAR_EXTRA.map((item) => (
        <Link
          key={item.key}
          className={cx('nv', activeKey === item.key && 'on')}
          to={item.to}
          search={item.search}
          aria-current={activeKey === item.key ? 'page' : undefined}
        >
          <Icon name={item.icon} />
          <span>{item.label}</span>
        </Link>
      ))}

      <Link
        className={cx('nv', activeKey === 'pengaturan' && 'on')}
        to="/pengaturan"
        aria-current={activeKey === 'pengaturan' ? 'page' : undefined}
      >
        <Icon name="settings" />
        <span>Pengaturan</span>
      </Link>

      <div className="me">
        <span className="av" aria-hidden="true">
          {initialsOf(displayName)}
        </span>
        <div style={{ minWidth: 0 }}>
          <div className="rt" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {displayName}
          </div>
          <div
            className="xs muted"
            style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            {householdName}
          </div>
        </div>
      </div>
    </nav>
  )
}

export function AppTopBar() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState({
    select: (state) => state.location.search as { tab?: string; section?: string },
  })
  const { title, isMainTab, backTo } = pageTitleForPath(pathname, search)

  return (
    <header className={isMainTab ? 'top main' : 'top sub'}>
      {!isMainTab ? (
        <Link className="ib" to={backTo ?? '/'} aria-label="Kembali">
          <Icon name="arrow-left" />
        </Link>
      ) : null}
      <h1>{title}</h1>
      {pathname === '/' ? (
        <Link className="ib only-m" to="/riwayat" aria-label="Riwayat transaksi">
          <Icon name="receipt" />
        </Link>
      ) : null}
      {isMainTab ? (
        <Link className="ib only-m" to="/pengaturan" aria-label="Pengaturan">
          <Icon name="settings" />
        </Link>
      ) : null}
    </header>
  )
}

export function AppMobileBottom({ onOpenCatat }: { onOpenCatat: () => void }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const activeKey = activeNavKey(pathname)
  const { isMainTab } = pageTitleForPath(pathname)

  if (!isMainTab) return null

  return (
    <>
      <button
        type="button"
        className="fab"
        onClick={onOpenCatat}
        aria-label="Catat"
        data-testid="mobile-fab-catat"
      >
        <Icon name="plus" />
      </button>

      <nav className="tabs" aria-label="Navigasi utama">
        {MAIN_TABS.map((item) => (
          <Link
            key={item.key}
            to={item.to}
            aria-current={activeKey === item.key ? 'page' : undefined}
          >
            <span className="pill">
              <Icon name={item.icon} />
            </span>
            <span>{item.label === 'Rekening & Aset' ? 'Rekening' : item.label}</span>
          </Link>
        ))}
      </nav>
    </>
  )
}

export function CatatMenuSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Catat"
      testId="catat-menu-sheet"
      actions={
        <button type="button" className="btn sec2" onClick={onClose}>
          Batal
        </button>
      }
    >
      <span className="lbl">Transaksi detail</span>
      <div>
        <Link className="row" to="/catat" search={{ kind: 'expense' }} onClick={onClose}>
          <span className="tile r">
            <Icon name="arrow-up-right" />
          </span>
          <div className="grow">
            <div className="rt">Pengeluaran</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
        <Link className="row" to="/catat" search={{ kind: 'income' }} onClick={onClose}>
          <span className="tile g">
            <Icon name="arrow-down-left" />
          </span>
          <div className="grow">
            <div className="rt">Pemasukan</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
        <Link className="row" to="/catat" search={{ kind: 'transfer' }} onClick={onClose}>
          <span className="tile i">
            <Icon name="arrow-left-right" />
          </span>
          <div className="grow">
            <div className="rt">Transfer</div>
            <div className="rs">Antar-rekening keluarga</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
        <Link className="row" to="/catat" search={{ kind: 'refund' }} onClick={onClose}>
          <span className="tile">
            <Icon name="undo-2" />
          </span>
          <div className="grow">
            <div className="rt">Pengembalian belanja</div>
            <div className="rs">Mengurangi realisasi pos</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
      </div>

      <span className="lbl">Pembaruan ringkas &amp; dana</span>
      <div>
        <Link className="row" to="/ringkas" onClick={onClose}>
          <span className="tile a">
            <Icon name="pencil" />
          </span>
          <div className="grow">
            <div className="rt">Perbarui pemakaian</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
        <Link className="row" to="/ringkas" onClick={onClose}>
          <span className="tile a">
            <Icon name="hand-coins" />
          </span>
          <div className="grow">
            <div className="rt">Tambahan dana</div>
          </div>
          <Icon name="chevron-right" size="s" className="chev" />
        </Link>
      </div>
    </BottomSheet>
  )
}

export function useCatatSheet() {
  const [open, setOpen] = useState(false)
  return { open, openSheet: () => setOpen(true), closeSheet: () => setOpen(false) }
}
