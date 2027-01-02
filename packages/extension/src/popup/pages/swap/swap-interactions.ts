import type { RheaSwapToken } from '@/services/swap/rhea'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'

export interface SwapCatalogFilter {
  readonly search: string
  readonly network: string
}

export interface SwapInteractions {
  setAmountIn: (value: string) => void
  selectToken: (side: 'in' | 'out') => void
  filterCatalogTokens: (
    side: 'in' | 'out',
    tokens: readonly RheaSwapToken[]
  ) => readonly RheaSwapToken[]
  applyCatalogToken: (side: 'in' | 'out', token: RheaSwapToken) => void
  loadCatalogTokens: (
    side: 'in' | 'out',
    filter: SwapCatalogFilter,
    onTokens: (tokens: readonly RheaSwapToken[]) => void,
    isCancelled: () => boolean
  ) => Promise<void>
  applyShieldPickerKey: (side: 'in' | 'out', key: string) => void
  switchTokens: () => void
  getQuote: () => void
  confirm: () => void
  cancelReview: () => void
  refreshQuote: () => void
  retryCatalog: () => void
  selectMaximum: () => void
  routesOpen: boolean
  setRoutesOpen: (open: boolean) => void
  selectProviderRoute: (routeIndex: number) => void
  acceptNewPrice: () => void
  changeDomain: (domain: SwapBalanceDomain) => void
  connect: () => void
  retryFee: () => void
  retryPreparation: () => void
  invalidateQuote: () => void
  selectZecSource: (fundingSource: import('@/types').FundingSource, address: string) => void
  selectZecDestination: (fundingSource: import('@/types').FundingSource) => void
  continueApproval: () => void
  canContinueApproval: boolean
  gas: ReturnType<typeof import('./hooks/use-swap-gas-station-payment').useSwapGasStationPayment>
  applyGasFeeSelection: (selection: EvmFeeSelection) => void
}
