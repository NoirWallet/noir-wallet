/**
 * The tabs above the two trackers, /PQAI and /BN254Monitor. Each is a page of its own, so the tabs
 * are links; a click switches between them without loading the site again (openPage).
 */
import './monitor-tabs.css'
import { openPage } from '../navigate'
import { BN254, QUANTUM, type SeoPage } from '../seo'
import { PqIcon } from './PqIcons'

const TABS = [
  { page: QUANTUM, label: 'Quantum tracker', icon: 'tracker', size: 19 },
  { page: BN254, label: 'BN254 alert', icon: 'alert', size: 17 }
] as const

export function MonitorTabs({ current }: { current: SeoPage }) {
  return (
    <nav className="wrap-n mt" aria-label="Trackers">
      {TABS.map(({ page, label, icon, size }) => (
        <a
          key={page.path}
          href={page.path}
          aria-current={page === current ? 'page' : undefined}
          onClick={openPage}
        >
          <PqIcon name={icon} size={size} />
          <span data-label={label}>{label}</span>
        </a>
      ))}
    </nav>
  )
}
