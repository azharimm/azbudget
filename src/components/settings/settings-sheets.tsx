import { Icon } from '@/components/icon'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import type { MemberSummary } from '@/shared/auth'

export function LogoutConfirmSheet({
  open,
  onClose,
  userEmail,
  pendingCount,
  loggingOut,
  error,
  onSimpleSignOut,
  onSyncAndOut,
  onExportPending,
  onDiscardAndOut,
}: {
  open: boolean
  onClose: () => void
  userEmail: string
  pendingCount: number
  loggingOut: boolean
  error: string | null
  onSimpleSignOut: () => Promise<void>
  onSyncAndOut: () => Promise<void>
  onExportPending: () => void
  onDiscardAndOut: () => Promise<void>
}) {
  if (pendingCount > 0) {
    return (
      <BottomSheet
        open={open}
        onClose={() => {
          if (!loggingOut) onClose()
        }}
        title="Keluar sebelum tersinkron?"
        testId="logout-pending-modal"
        actions={
          <button type="button" className="btn ghost" onClick={onClose} disabled={loggingOut}>
            Batal
          </button>
        }
      >
        <div className="col" style={{ gap: 12 }}>
          <p className="muted">
            Masih ada {pendingCount} perubahan yang belum terkirim ({userEmail}). Data lokal dihapus setelah kamu
            keluar agar akun berikutnya tidak melihat drafmu.
          </p>
          {error ? (
            <div className="ban r" role="alert">
              <Icon name="alert-circle" />
              <div className="grow">{error}</div>
            </div>
          ) : null}
          <div className="col" style={{ gap: 8 }}>
            <button
              type="button"
              className="btn"
              disabled={loggingOut}
              data-testid="logout-sync-and-out"
              onClick={() => void onSyncAndOut()}
            >
              <Icon name="refresh-cw" />
              {loggingOut ? 'Menyinkronkan...' : 'Tunggu online & sinkronkan'}
            </button>
            <button
              type="button"
              className="btn sec2"
              disabled={loggingOut}
              data-testid="logout-export-pending"
              onClick={onExportPending}
            >
              <Icon name="download" />
              Ekspor perubahan tertunda (JSON)
            </button>
            <button
              type="button"
              className="btn danger2"
              disabled={loggingOut}
              data-testid="logout-discard-and-out"
              onClick={() => void onDiscardAndOut()}
            >
              <Icon name="trash-2" />
              Hapus perubahan lokal &amp; keluar
            </button>
          </div>
        </div>
      </BottomSheet>
    )
  }

  return (
    <BottomSheet
      open={open}
      onClose={() => {
        if (!loggingOut) onClose()
      }}
      title="Keluar dari akun ini?"
      testId="logout-confirm-sheet"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose} disabled={loggingOut}>
            Batal
          </button>
          <button
            type="button"
            className="btn danger2"
            disabled={loggingOut}
            data-testid="confirm-signout-button"
            onClick={() => void onSimpleSignOut()}
          >
            <Icon name="log-out" />
            {loggingOut ? 'Keluar...' : 'Keluar'}
          </button>
        </>
      }
    >
      <p className="muted">
        Kamu masuk sebagai <b>{userEmail}</b>. Cache lokal di perangkat ini akan dibersihkan setelah keluar.
      </p>
      {error ? (
        <div className="ban r" role="alert">
          <Icon name="alert-circle" />
          <div className="grow">{error}</div>
        </div>
      ) : null}
    </BottomSheet>
  )
}

export function InstallAppSheet({
  open,
  onClose,
  canPromptInstall,
  installed,
  onInstall,
}: {
  open: boolean
  onClose: () => void
  canPromptInstall: boolean
  installed: boolean
  onInstall: () => Promise<void>
}) {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={installed ? 'AzBudget siap dipasang' : 'Pasang AzBudget?'}
      testId="install-app-sheet"
      actions={
        installed ? (
          <button type="button" className="btn" onClick={onClose}>
            Selesai
          </button>
        ) : (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>
              Nanti saja
            </button>
            <button type="button" className="btn" onClick={() => void onInstall()}>
              <Icon name="download" />
              {canPromptInstall ? 'Pasang sekarang' : 'Tutup panduan'}
            </button>
          </>
        )
      }
    >
      {installed ? (
        <div className="ban g" role="status">
          <Icon name="circle-check" />
          <div className="grow">
            <b>Aplikasi terpasang</b>
            <p>Sekarang AzBudget dapat dibuka langsung dari layar utama.</p>
          </div>
        </div>
      ) : (
        <div className="col" style={{ gap: 10 }}>
          <p className="muted">
            Buka AzBudget lebih cepat dari layar utama. Tanpa instalasi pun tetap bisa dipakai lewat browser.
          </p>
          {!canPromptInstall ? (
            <p className="note">
              <Icon name="info" size="s" />
              <span>
                Jika tombol pasang browser belum muncul, buka menu browser lalu pilih <b>Tambahkan ke layar utama</b>{' '}
                (atau <b>Install app</b>).
              </span>
            </p>
          ) : null}
        </div>
      )}
    </BottomSheet>
  )
}

export function RevokeMemberSheet({
  member,
  removing,
  onClose,
  onConfirm,
}: {
  member: MemberSummary | null
  removing: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
}) {
  return (
    <BottomSheet
      open={member !== null}
      onClose={() => {
        if (!removing) onClose()
      }}
      title={`Cabut akses ${member?.name ?? 'anggota'}?`}
      testId="revoke-member-sheet"
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose} disabled={removing}>
            Batal
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => void onConfirm()}
            disabled={removing}
            data-testid="confirm-remove-member"
          >
            <Icon name="user-x" />
            {removing ? 'Mencabut...' : 'Cabut akses'}
          </button>
        </>
      }
    >
      <p className="muted">
        {member
          ? `${member.name} (${member.email}) tidak akan bisa mengakses ruang keluarga ini pada permintaan berikutnya. Riwayat keluarga tetap utuh. Undangan baru bisa dibuat setelah ada slot tersedia.`
          : ''}
      </p>
    </BottomSheet>
  )
}
