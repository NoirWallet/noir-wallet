/**
 * The quantum tracker's plain-language model: four steps, by one question: can you move your
 * assets to a quantum-safe key on the live network? Free of browser, React and Vite globals, like
 * the rest of privacy/.
 */
import { COMING_SOON } from './pq'
import { PQ_VALUES } from './pq-values'

/**
 * What puts a chain at each status; pq-notes.ts and pq-others.ts are graded by these:
 * - `none`: no plan found in its docs. It comes before the first step
 * - `research`: no technical spec yet
 * - `planned`: designed, not live yet
 * - `testing`: on test networks
 * - `available`: usable on the live network
 */
export type PqStatus = 'available' | 'testing' | 'planned' | 'research' | 'none'

/** The steps in the order a chain takes them */
export const PQ_STEPS: readonly PqStatus[] = ['research', 'planned', 'testing', 'available']

export const STATUS_LABELS: Readonly<Record<PqStatus, string>> = {
  none: 'No public plan',
  research: 'Research',
  planned: 'Proposed',
  testing: 'Testing',
  available: 'Live option'
}

/** What each status means, for readers */
export const STATUS_HINTS: Readonly<Record<PqStatus, string>> = {
  none: 'No published plan found.',
  research: 'Teams are exploring options.',
  planned: 'A design is under review.',
  testing: 'Developers are testing it.',
  available: 'Eligible accounts can opt in.'
}

/** What happens to an address when its owner takes a quantum-safe key, by the project's own plan */
export type PqAddress = 'stays' | 'planned' | 'changes' | 'open' | 'none'

export const ADDRESS_LABELS: Readonly<Record<PqAddress, string>> = {
  stays: 'Same address',
  planned: 'Planned to stay',
  changes: 'New address',
  open: 'Undecided',
  none: 'No plan'
}

/** How many steps are filled, 1 to 4; 0 without a public plan */
export function statusStep(status: PqStatus): number {
  return PQ_STEPS.indexOf(status) + 1
}

/** The page's order: Zcash first, as Noir is built around it, then by what each chain is worth */
export function byValue(a: { readonly id: string }, b: { readonly id: string }): number {
  const value = ({ id }: { readonly id: string }) =>
    id === 'zcash' ? Number.MAX_VALUE : (PQ_VALUES[id] ?? 0)
  return value(b) - value(a)
}

export type PqGroup = 'noir' | 'soon'

export function chainGroup(id: string): PqGroup {
  return COMING_SOON.includes(id) ? 'soon' : 'noir'
}

const PANEL_HASH = '#chain-'

export function chainHash(id: string): string {
  return `${PANEL_HASH}${id}`
}

/** The chain an address opens the panel for (#chain-zcash), or null */
export function chainFromHash(hash: string): string | null {
  const id = hash.startsWith(PANEL_HASH) ? hash.slice(PANEL_HASH.length) : ''
  return /^[a-z0-9-]+$/.test(id) ? id : null
}
