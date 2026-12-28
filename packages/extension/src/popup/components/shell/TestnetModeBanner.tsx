import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'

export function TestnetModeBanner() {
  if (DEFAULT_NETWORK !== 'testnet') return null
  return (
    <div className="shrink-0 bg-warning-surface py-1 text-center text-xs font-semibold text-warning">
      TESTNET
    </div>
  )
}
