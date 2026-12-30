import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { createGasStationQuote } from '@/services/gas-station/operation'
import { gasTokenUsd, referenceTierFreezeUsd } from '@/services/gas-station/fee-display'
import { useGasFundingPreview } from './use-funding-preview'

export function useGasStationFormFeeBalance(input: {
  readonly enabled: boolean
  readonly walletId: string | null
  readonly networkMode: string
  readonly chainId: string
  readonly feeAmountRaw: string | null
  readonly feeLoading: boolean
  readonly l1FeeWei?: string | null
  /** Optional reference fee for indicative estimates; never replaces the review quote. */
  readonly standardFeeAmountRaw?: string | null
  readonly nativeDecimals?: number
  readonly payer?: 'token' | 'station'
  /** NEAR token-tab expected consumption; station freeze still uses `feeAmountRaw`. */
  readonly tokenFeeAmountRaw?: string | null
}): {
  readonly available: string | null
  readonly freezeUsd: string | null
  readonly displayUsd: string | null
} {
  const { chains } = useChains(gasStationApi)
  const standardAmount = input.standardFeeAmountRaw
    ? addEvmL1FeeWei(input.standardFeeAmountRaw, input.l1FeeWei)
    : null
  const selectedAmount = input.feeAmountRaw
    ? addEvmL1FeeWei(input.feeAmountRaw, input.l1FeeWei)
    : null
  const operation = createGasStationQuote({
    chainId: input.chainId,
    amount: standardAmount ?? selectedAmount,
    feeLoading: input.feeLoading,
    chains
  })
  const scope =
    input.enabled && input.walletId && input.networkMode === 'mainnet'
      ? gasStationNetworkScope(input.networkMode)
      : null
  const { balance } = useBalance(gasStationApi, scope)
  const { quote } = useGasFundingPreview(input.enabled ? operation : null)
  const freezeUsd =
    quote && input.feeAmountRaw && input.standardFeeAmountRaw && input.nativeDecimals != null
      ? referenceTierFreezeUsd(
          input.feeAmountRaw,
          input.standardFeeAmountRaw,
          input.l1FeeWei,
          quote,
          input.nativeDecimals
        )
      : standardAmount === null
        ? (quote?.estimated_freeze_usd ?? null)
        : null
  const tokenAmount = input.tokenFeeAmountRaw
    ? addEvmL1FeeWei(input.tokenFeeAmountRaw, input.l1FeeWei)
    : selectedAmount
  const tokenUsd =
    quote && tokenAmount && input.nativeDecimals != null
      ? gasTokenUsd(tokenAmount, input.nativeDecimals, quote.price)
      : null
  return {
    available: input.enabled ? (balance?.available ?? null) : null,
    freezeUsd: input.enabled ? freezeUsd : null,
    displayUsd: input.enabled ? (input.payer === 'token' ? tokenUsd : freezeUsd) : null
  }
}
