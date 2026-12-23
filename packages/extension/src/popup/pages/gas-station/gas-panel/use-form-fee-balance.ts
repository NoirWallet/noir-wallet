import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import { gasStationWalletScope } from '@/store/gas-station-store'
import { gasStationApi } from '../api/popup-client'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { createGasStationQuote } from './operation'
import { useGasFundingPreview } from './use-funding-preview'

export function useGasStationFormFeeBalance(input: {
  readonly enabled: boolean
  readonly walletId: string | null
  readonly networkMode: string
  readonly chainId: string
  readonly feeAmountRaw: string | null
  readonly feeLoading: boolean
  readonly l1FeeWei?: string | null
}): {
  readonly available: string | null
  readonly freezeUsd: string | null
} {
  const { chains } = useChains(gasStationApi)
  const operation = createGasStationQuote({
    chainId: input.chainId,
    amount: input.feeAmountRaw ? addEvmL1FeeWei(input.feeAmountRaw, input.l1FeeWei) : null,
    feeLoading: input.feeLoading,
    chains
  })
  const scope =
    input.enabled && input.walletId && input.networkMode === 'mainnet'
      ? gasStationWalletScope(input.networkMode, input.walletId)
      : null
  const { balance } = useBalance(gasStationApi, scope)
  const { quote } = useGasFundingPreview(input.enabled ? operation : null)
  return {
    available: input.enabled ? (balance?.available ?? null) : null,
    freezeUsd: input.enabled ? (quote?.estimated_freeze_usd ?? null) : null
  }
}
