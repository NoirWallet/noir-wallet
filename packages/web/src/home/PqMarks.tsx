/** Small marks the quantum tracker, its list and its chain panel share */
import { Coin } from './PqLogos'
import type { PqChain } from './privacy/pq-notes'
import { PQ_STEPS, statusStep, type PqStatus } from './privacy/pq-status'

/** Four steps, filled up to the status; the words beside it say the same */
export function Meter({ status }: { status: PqStatus }) {
  return (
    <span className={`pq-meter is-${status}`} aria-hidden="true">
      {PQ_STEPS.map((step, index) => (
        <i key={step} className={index < statusStep(status) ? 'is-lit' : undefined} />
      ))}
    </span>
  )
}

/** The chain's mark, name and ticker; `size` is the mark's, in pixels */
export function Identity({
  chain,
  size = 24
}: {
  chain: Pick<PqChain, 'id' | 'name' | 'symbol'>
  size?: number
}) {
  return (
    <span className="pq-id">
      <Coin id={chain.id} size={size} />
      <strong>{chain.name}</strong>
      <em>{chain.symbol}</em>
    </span>
  )
}
