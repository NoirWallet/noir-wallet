import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { TransactionGraph } from '@/core/transactions/domain'
import { getChainAdapter } from '@/services/chains'
import type { SendFamily } from '@/services/send/send-family'

export interface OnchainTransferSubmission {
  readonly status: 'broadcast' | 'signed-pending-broadcast'
  readonly graph: TransactionGraph
}

interface OnchainResultAdapter {
  readonly feeDecimals: number
  readonly feeSymbol: string
  readonly feeLabel?: string
  readonly totalLabel?: string
  readonly showTotalForTokens?: boolean
  readonly resolveFeeSymbol?: (chain: PortfolioChainView) => string | undefined
}

const adapters = {
  bitcoin: {
    feeDecimals: 8,
    feeSymbol: 'BTC',
    showTotalForTokens: true
  },
  evm: {
    feeDecimals: 18,
    feeSymbol: 'ETH',
    feeLabel: 'Max network fee',
    totalLabel: 'Maximum total',
    resolveFeeSymbol: chain =>
      chain.assets.find(entry => entry.asset.kind === 'native')?.metadata.symbol
  },
  near: {
    feeDecimals: 24,
    feeSymbol: 'NEAR',
    totalLabel: 'Total'
  },
  solana: { feeDecimals: 9, feeSymbol: 'SOL' }
} satisfies Record<SendFamily, OnchainResultAdapter>

export type OnchainResultFamily = keyof typeof adapters

export function getOnchainResultAdapter(
  family: OnchainResultFamily,
  chain: PortfolioChainView,
  asset: PortfolioAssetView
) {
  const adapter: OnchainResultAdapter = adapters[family]
  return {
    client: getChainAdapter(family).transaction,
    feeDecimals: adapter.feeDecimals,
    feeSymbol: adapter.resolveFeeSymbol?.(chain) ?? adapter.feeSymbol,
    feeLabel: adapter.feeLabel ?? 'Network fee',
    totalLabel: adapter.totalLabel ?? 'Total',
    showTotal: asset.asset.kind === 'native' || adapter.showTotalForTokens === true
  }
}
