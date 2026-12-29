import { cx } from '@/lib/cx'

export type IllustrationName =
  | 'home'
  | 'board'
  | 'receipt'
  | 'wallet'
  | 'jar'
  | 'plant'
  | 'calendar'
  | 'mail'
  | 'mailbad'
  | 'mailok'
  | 'folder'
  | 'search'
  | 'history'
  | 'cloud'
  | 'cloudok'
  | 'offline'
  | 'lock'
  | 'lockbad'
  | 'done'
  | 'doc'
  | 'box'
  | 'assets'
  | 'scale'
  | 'device'
  | 'couple'
  | 'shield'

function badgeSvg(x: number, y: number, kind: 'r' | 'w' | 'g' | 'n' = 'r'): string {
  const fill = { r: 'red', w: 'amber', g: 'green', n: 'sand' }[kind]
  const glyph = {
    r: `<path d="M${x} ${y - 6}v7M${x} ${y + 6}v.1" stroke="#fff" stroke-width="2.6"/>`,
    w: `<path d="M${x} ${y - 6}v7M${x} ${y + 6}v.1" stroke="#3b2a10" stroke-width="2.6"/>`,
    g: `<path d="M${x - 6} ${y}l4 4 8-8" stroke="#fff" stroke-width="2.6"/>`,
    n: `<path d="M${x - 5} ${y}h10M${x} ${y - 5}v10" stroke-width="2.2"/>`,
  }[kind]
  return `<circle cx="${x}" cy="${y}" r="13" fill="var(--il-${fill})"/>${glyph}`
}

const CAL_CELLS = [0, 1, 2]
  .flatMap((i) =>
    [0, 1].map(
      (j) =>
        `<rect x="${72 + i * 22}" y="${78 + j * 20}" width="12" height="10" rx="2" fill="var(--il-${i === 1 && j === 0 ? 'sand' : 'green2'})"/>`,
    ),
  )
  .join('')

const MAIL_BODY =
  '<rect x="54" y="58" width="92" height="66" rx="8" fill="var(--il-paper)"/><path d="M58 63l42 32 42-32"/><path d="M58 120l30-30M142 120l-30-30" stroke="var(--il-line)" opacity=".7"/>'

const CLOUD_BASE =
  '<rect x="78" y="96" width="44" height="28" rx="5" fill="var(--il-sand)"/><circle cx="88" cy="110" r="3" fill="var(--il-green)"/><path d="M98 110h14"/><path d="M70 96a18 18 0 0 1-3-35.7A26 26 0 0 1 117 52a22 22 0 0 1 9 44Z" fill="var(--il-paper)"/>'

const LOCK_BASE =
  '<path d="M82 70V56a18 18 0 0 1 36 0v14" stroke-width="2"/><path d="M78 70V56a22 22 0 0 1 44 0v14h-9V56a13 13 0 0 0-26 0v14Z" fill="var(--il-sand)"/><rect x="66" y="68" width="68" height="56" rx="10" fill="var(--il-green)"/><circle cx="100" cy="92" r="7" fill="var(--il-paper)"/><path d="M100 99v10" stroke="#fff" stroke-width="3"/>'

const BODIES: Record<IllustrationName, string> = {
  home: '<path d="M62 70 100 40l38 30v54H62Z" fill="var(--il-paper)"/><path d="M52 78 100 38l48 40-5 6-43-36-43 36Z" fill="var(--il-green)"/><rect x="72" y="88" width="18" height="36" rx="2" fill="var(--il-amber)"/><rect x="104" y="90" width="22" height="18" rx="2" fill="var(--il-green2)"/><path d="M115 90v18M104 99h22"/><circle cx="100" cy="70" r="6" fill="var(--il-green2)"/>',
  board: `<rect x="66" y="36" width="68" height="88" rx="8" fill="var(--il-paper)"/><rect x="84" y="30" width="32" height="13" rx="4" fill="var(--il-amber)"/><path d="M80 60h40M80 76h40M80 92h26" stroke-dasharray="4 6" opacity=".6"/>${badgeSvg(132, 108, 'n')}`,
  receipt:
    '<path d="M70 32h60v92l-10-6-10 6-10-6-10 6-10-6-10 6Z" fill="var(--il-paper)"/><path d="M78 32h44"/><rect x="82" y="44" width="36" height="10" rx="3" fill="var(--il-green2)"/><path d="M82 68h36M82 82h36M82 96h22" stroke-dasharray="4 6" opacity=".6"/>',
  wallet:
    '<path d="M64 62V52a8 8 0 0 1 8-8h50a8 8 0 0 1 8 8v10" fill="var(--il-green2)"/><rect x="56" y="60" width="88" height="64" rx="10" fill="var(--il-green)"/><path d="M144 82h-22a10 10 0 0 0 0 20h22Z" fill="var(--il-sand)"/><circle cx="123" cy="92" r="2.5" fill="var(--il-line)"/>',
  jar: '<rect x="80" y="34" width="40" height="12" rx="3" fill="var(--il-amber)"/><path d="M84 46v8c-12 5-16 13-16 24v36a10 10 0 0 0 10 10h44a10 10 0 0 0 10-10V78c0-11-4-19-16-24v-8Z" fill="var(--il-paper)"/><rect x="82" y="78" width="36" height="24" rx="4" fill="var(--il-green2)"/><path d="M90 90h20" stroke-dasharray="4 6" opacity=".6"/>',
  plant:
    '<path d="M100 92V56"/><path d="M100 76C84 76 74 66 74 52c16 0 26 10 26 24Z" fill="var(--il-green)"/><path d="M100 66c0-16 10-26 26-26 0 16-10 26-26 26Z" fill="var(--il-green2)"/><path d="M78 100h44l-5 24H83Z" fill="var(--il-sand)"/><rect x="74" y="90" width="52" height="11" rx="3" fill="var(--il-amber)"/>',
  calendar: `<rect x="58" y="44" width="84" height="80" rx="9" fill="var(--il-paper)"/><path d="M58 66V53a9 9 0 0 1 9-9h66a9 9 0 0 1 9 9v13Z" fill="var(--il-green)"/><path d="M80 36v16M120 36v16" stroke-width="3"/>${CAL_CELLS}`,
  mail: MAIL_BODY,
  mailbad: MAIL_BODY + badgeSvg(142, 62, 'r'),
  mailok: MAIL_BODY + badgeSvg(142, 62, 'g'),
  folder:
    '<path d="M54 52a8 8 0 0 1 8-8h24l10 12h42a8 8 0 0 1 8 8v52a8 8 0 0 1-8 8H62a8 8 0 0 1-8-8Z" fill="var(--il-sand)"/><path d="M54 76a6 6 0 0 1 6-6h80a6 6 0 0 1 6 6v40a8 8 0 0 1-8 8H62a8 8 0 0 1-8-8Z" fill="var(--il-amber)"/><path d="M84 97h32" stroke-dasharray="4 6" opacity=".6"/>',
  search:
    '<rect x="58" y="40" width="64" height="84" rx="8" fill="var(--il-paper)"/><path d="M70 60h40M70 76h28M70 92h18" stroke-dasharray="4 6" opacity=".6"/><circle cx="120" cy="94" r="18" fill="var(--il-green2)"/><path d="M131 108l3-3 15 16-3 3Z" fill="var(--il-amber)"/><path d="M114 88l12 12M126 88l-12 12"/>',
  history:
    '<path d="M84 124l6-20h20l6 20Z" fill="var(--il-sand)"/><circle cx="100" cy="74" r="36" fill="var(--il-paper)"/><path d="M100 52v22l14 9" stroke-width="3"/><path d="M100 44v4M100 100v4M70 74h4M126 74h4"/>',
  cloud: CLOUD_BASE + badgeSvg(128, 90, 'r'),
  cloudok: CLOUD_BASE + badgeSvg(128, 90, 'g'),
  offline:
    '<rect x="72" y="32" width="56" height="92" rx="10" fill="var(--il-paper)"/><rect x="80" y="44" width="40" height="62" rx="4" fill="var(--il-green2)"/><path d="M94 115h12"/><path d="M88 68a18 18 0 0 1 24 0M94 76a9 9 0 0 1 12 0M100 84v.1M89 86l22-26"/>',
  lock: LOCK_BASE,
  lockbad: LOCK_BASE + badgeSvg(132, 72, 'w'),
  done: '<rect x="66" y="36" width="68" height="88" rx="8" fill="var(--il-paper)"/><rect x="84" y="30" width="32" height="13" rx="4" fill="var(--il-green)"/><circle cx="100" cy="82" r="20" fill="var(--il-green2)"/><path d="M91 82l6 6 12-12" stroke-width="2.6"/>',
  doc: `<path d="M68 40a8 8 0 0 1 8-8h34l24 24v60a8 8 0 0 1-8 8H76a8 8 0 0 1-8-8Z" fill="var(--il-paper)"/><path d="M110 32v16a8 8 0 0 0 8 8h16Z" fill="var(--il-sand)"/><path d="M82 72h36M82 86h28M82 100h18" opacity=".75"/>${badgeSvg(132, 108, 'r')}`,
  box: '<rect x="64" y="66" width="72" height="58" rx="4" fill="var(--il-sand)"/><rect x="58" y="48" width="84" height="20" rx="4" fill="var(--il-amber)"/><rect x="88" y="84" width="24" height="10" rx="5" fill="var(--il-paper)"/>',
  assets:
    '<path d="M54 66 100 38l46 28Z" fill="var(--il-amber)"/><rect x="58" y="112" width="84" height="12" rx="2" fill="var(--il-sand)"/><rect x="66" y="66" width="14" height="46" fill="var(--il-paper)"/><rect x="93" y="66" width="14" height="46" fill="var(--il-paper)"/><rect x="120" y="66" width="14" height="46" fill="var(--il-paper)"/><circle cx="100" cy="56" r="4" fill="var(--il-paper)"/>',
  scale:
    '<path d="M80 124l8-12h24l8 12Z" fill="var(--il-sand)"/><rect x="96" y="46" width="8" height="66" fill="var(--il-sand)"/><path d="M68 56 56 86h24ZM132 56l-12 30h24Z"/><path d="M54 86h28a14 10 0 0 1-28 0Z" fill="var(--il-green)"/><path d="M118 86h28a14 10 0 0 1-28 0Z" fill="var(--il-amber)"/><rect x="62" y="52" width="76" height="7" rx="3.5" fill="var(--il-paper)"/><circle cx="100" cy="44" r="7" fill="var(--il-amber)"/>',
  device:
    '<path d="M92 100h16l4 18H88Z" fill="var(--il-sand)"/><rect x="54" y="44" width="92" height="60" rx="8" fill="var(--il-paper)"/><rect x="62" y="52" width="76" height="44" rx="4" fill="var(--il-green2)"/><rect x="78" y="118" width="44" height="6" rx="3" fill="var(--il-sand)"/>',
  couple:
    '<path d="M54 78 100 42l46 36v46H54Z" fill="var(--il-paper)"/><path d="M46 84 100 40l54 44-6 7-48-39-48 39Z" fill="var(--il-green)"/><circle cx="84" cy="86" r="9" fill="var(--il-sand)"/><path d="M70 124v-10a14 14 0 0 1 28 0v10Z" fill="var(--il-green2)"/><circle cx="116" cy="86" r="9" fill="var(--il-sand)"/><path d="M102 124v-10a14 14 0 0 1 28 0v10Z" fill="var(--il-amber)"/>',
  shield:
    '<path d="M80 124l6-20h28l6 20Z" fill="var(--il-sand)"/><path d="M100 36l34 12v22c0 22-14 36-34 44-20-8-34-22-34-44V48Z" fill="var(--il-green2)"/><path d="M86 74l10 10 18-19" stroke-width="3"/>',
}

export function Illustration({ name, className }: { name: IllustrationName; className?: string }) {
  const inner =
    '<path d="M38 122a62 62 0 1 1 124 0" fill="var(--il-bg)" stroke="none"/>' +
    '<ellipse cx="100" cy="124" rx="72" ry="7" fill="var(--il-ground)" stroke="none"/>' +
    BODIES[name]

  return (
    <svg
      className={cx('il', className)}
      viewBox="0 0 200 140"
      aria-hidden="true"
      fill="none"
      stroke="var(--il-line)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  )
}
