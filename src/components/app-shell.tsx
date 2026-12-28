import { Link, useRouterState } from '@tanstack/react-router'
import type { CSSProperties } from 'react'
import { Icon } from '@/components/icon'
import { Toggles } from '@/components/language-toggle'
import { useLocale } from '@/components/providers/locale-provider'
import { useSession } from '@/components/providers/session-provider'
import { activeNavKey, BOTTOM_ITEMS, SIDEBAR_ITEMS } from '@/lib/navigation'
import { initialsOf } from '@/lib/people'

/**
 * Workspace chrome ported 1:1 from Leon's mockup sidebar partial:
 * - desktop `.side` rail (248px grid column) with brand, primary CTA, six links,
 *   real account card and theme/language toggles
 * - mobile `.m-top` sticky bar and fixed `.m-bottom` 5-slot tab bar with the
 *   centre `+ Catat` FAB
 * Rendered as siblings before `<main>` so the `.shell` grid matches the mockup.
 */
export function AppChrome() {
  const { t } = useLocale()
  const { me } = useSession()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const activeKey = activeNavKey(pathname)

  const user = me?.user
  const membership = me?.membership
  const memberCount = me?.members.length ?? 1
  const displayName = user?.name ?? t('Member', 'Anggota')
  const householdName = membership?.household.name ?? t('Family space', 'Ruang keluarga')
  const timezone = membership?.household.timezone ?? 'Asia/Jakarta'

  return (
    <>
      <a className="skip" href="#main">
        {t('Skip to content', 'Lompat ke konten')}
      </a>

      <header className="m-top">
        <Brand />
        <span className="sp" />
        <Link className="btn ghost iconbtn" to="/pengaturan" aria-label={t('Settings', 'Pengaturan')}>
          <Icon name="settings" />
        </Link>
        <Toggles />
      </header>

      <aside className="side" aria-label={t('Family space navigation', 'Navigasi ruang keluarga')}>
        <Brand style={{ margin: '4px 4px 10px' }} />
        <Link className="btn primary side-cta" to="/catat">
          <Icon name="plus" />
          <span>{t('+ Record', '+ Catat')}</span>
        </Link>

        {SIDEBAR_ITEMS.map((item) => (
          <Link
            key={item.key}
            className="slink"
            to={item.to}
            aria-current={activeKey === item.key ? 'page' : undefined}
          >
            <Icon name={item.icon} />
            <span>{t(item.labelEn, item.labelId)}</span>
          </Link>
        ))}

        <span className="grow" />

        <div className="side-acct">
          <div className="side-user">
            <span className="avatar" aria-hidden="true">
              {initialsOf(displayName)}
            </span>
            <div style={{ minWidth: 0 }}>
              <b
                style={{
                  display: 'block',
                  fontSize: 13,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={householdName}
              >
                {householdName}
              </b>
              <small
                className="muted mono"
                style={{
                  display: 'block',
                  fontSize: 11,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={user?.email}
              >
                {user?.email ?? ''}
              </small>
            </div>
          </div>
          <div className="side-sim">
            {t(
              `${memberCount}-member family space · ${timezone}`,
              `Ruang ${memberCount} anggota · ${timezone}`,
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8, flex: 'none' }}>
          <Toggles />
        </div>
      </aside>

      <nav className="m-bottom" aria-label={t('Main mobile menu', 'Menu utama HP')}>
        {BOTTOM_ITEMS.map((item) => {
          const isCenter = item.key === 'catat'
          return (
            <Link
              key={item.key}
              className={isCenter ? 'm-tab fab' : 'm-tab'}
              to={item.to}
              aria-current={activeKey === item.key ? 'page' : undefined}
            >
              <Icon name={item.icon} />
              <span>{t(item.mobileLabelEn ?? item.labelEn, item.mobileLabelId ?? item.labelId)}</span>
            </Link>
          )
        })}
      </nav>
    </>
  )
}

function Brand({ style }: { style?: CSSProperties }) {
  return (
    <Link className="brand" to="/" aria-label="AzBudget" style={style}>
      <img className="logo-mark" src="/brand/icon.svg" alt="" />
      <span className="wm">
        Az<b>Budget</b>
      </span>
    </Link>
  )
}
