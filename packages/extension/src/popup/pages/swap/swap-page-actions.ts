import type { RheaSwapToken } from '@/core/services/rhea-swap'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { SwapBalanceDomain } from '@/popup/pages/swap/swap-route'

export interface SwapCatalogFilter {
  readonly search: string
  readonly network: string
}

export interface SwapPageActions {
  setAmountIn: (value: string) => void
  selectToken: (side: 'in' | 'out') => void
  applyCatalogToken: (side: 'in' | 'out', token: RheaSwapToken) => void
  loadCatalogTokens: (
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
  selectProviderRoute: (routeIndex: number) => void
  acceptNewPrice: () => void
  changeDomain: (domain: SwapBalanceDomain) => void
  connect: () => void
  retryFee: () => void
  retryPreparation: () => void
  invalidateQuote: () => void
  selectZecSource: (fundingSource: import('@/types').FundingSource) => void
  selectZecDestination: (fundingSource: import('@/types').FundingSource) => void
  continueApproval: () => void
  setGasPayer: (payer: 'token' | 'station') => void
  applyGasFeeSelection: (selection: EvmFeeSelection) => void
}

const noop = () => {}

const idleActions: SwapPageActions = {
  setAmountIn: noop,
  selectToken: noop,
  applyCatalogToken: noop,
  loadCatalogTokens: async () => {},
  applyShieldPickerKey: noop,
  switchTokens: noop,
  getQuote: noop,
  confirm: noop,
  cancelReview: noop,
  refreshQuote: noop,
  retryCatalog: noop,
  selectMaximum: noop,
  selectProviderRoute: noop,
  acceptNewPrice: noop,
  changeDomain: noop,
  connect: noop,
  retryFee: noop,
  retryPreparation: noop,
  invalidateQuote: noop,
  selectZecSource: noop,
  selectZecDestination: noop,
  continueApproval: noop,
  setGasPayer: noop,
  applyGasFeeSelection: noop
}

let currentActions: SwapPageActions = idleActions

export function setSwapPageActions(actions: SwapPageActions): void {
  currentActions = actions
}

export function getSwapPageActions(): SwapPageActions {
  return currentActions
}

export function resetSwapPageActions(): void {
  currentActions = idleActions
}
