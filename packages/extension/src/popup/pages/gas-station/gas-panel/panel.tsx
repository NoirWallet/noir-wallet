import { useRef } from 'react'
import { GasStationPanelRates } from './components/rates'
import { GasStationPanelEmpty } from './components/empty'
import { gasStationApi } from '../api/popup-client'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { GasStationPanelTabs } from './components/tabs'
import { createGasStationQuote, type GasStationQuoteTarget } from './operation'
import { useGasFundingPreview } from './use-funding-preview'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import { exceedsGasStationBalance, gasTokenUsd, indicativeFreezeUsd } from './fee-display'
import { inflateGasStationGasAmount } from './requirement'

export interface GasStationFeeView {
  readonly selectedSpeed: 'low' | 'standard' | 'fast' | 'custom'
  readonly onSelectSpeed: (speed: 'low' | 'standard' | 'fast') => void | Promise<void>
  readonly onEditCustom: () => void
  readonly canEditCustom: boolean
  readonly tierAmounts: Partial<Record<'low' | 'standard' | 'fast', string>>
  readonly gasLimit: string | null
  readonly selectedFeePerGasWei: string | null
  readonly nativeDecimals: number
  readonly customFee: boolean
}

const tiers = ['low', 'standard', 'fast'] as const

export function GasStationPanel({
  operation,
  balanceScope,
  fee,
  payer,
  onPayerChange,
  onDeposit
}: {
  operation: GasStationQuoteTarget
  balanceScope: string | null
  fee: GasStationFeeView
  payer: 'token' | 'station'
  onPayerChange: (payer: 'token' | 'station') => void
  onDeposit: () => void
}) {
  const {
    selectedSpeed,
    onSelectSpeed,
    onEditCustom,
    canEditCustom,
    tierAmounts,
    gasLimit,
    selectedFeePerGasWei,
    nativeDecimals,
    customFee
  } = fee
  const feeSnapshot = useRef({
    amount: operation.amount,
    tierAmounts,
    gasLimit,
    selectedFeePerGasWei
  })
  if (!operation.feeLoading && operation.amount) {
    feeSnapshot.current = { amount: operation.amount, tierAmounts, gasLimit, selectedFeePerGasWei }
  }
  const feePending = !operation.amount || operation.feeLoading
  const stableAmount = operation.amount ?? feeSnapshot.current.amount
  const stableTiers = Object.keys(tierAmounts).length
    ? tierAmounts
    : feePending
      ? feeSnapshot.current.tierAmounts
      : tierAmounts
  const stableGasLimit = gasLimit ?? (feePending ? feeSnapshot.current.gasLimit : null)
  const stableFeePerGas =
    selectedFeePerGasWei ?? (feePending ? feeSnapshot.current.selectedFeePerGasWei : null)
  const { balance } = useBalance(gasStationApi, balanceScope)
  const { chains } = useChains(gasStationApi)
  const resolvedOperation = {
    ...operation,
    ...createGasStationQuote({
      chainId: operation.chainId,
      amount: operation.amount,
      feeLoading: operation.feeLoading,
      chains
    }),
    l1FeeWei: operation.l1FeeWei
  }
  const { quote, error, loading } = useGasFundingPreview({
    ...resolvedOperation,
    amount: stableAmount,
    feeLoading: resolvedOperation.feeLoading && !stableAmount
  })
  const tierRates = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = stableTiers[tier]
      if (tier === selectedSpeed && selectedFeePerGasWei)
        return [[tier, { feeWei: selectedFeePerGasWei, gasLimit: '1' }]]
      return amount && stableGasLimit ? [[tier, { feeWei: amount, gasLimit: stableGasLimit }]] : []
    })
  )
  const rateByTier = {
    ...tierRates,
    ...(selectedSpeed === 'custom' && selectedFeePerGasWei
      ? { custom: { feeWei: selectedFeePerGasWei, gasLimit: '1' } }
      : selectedSpeed === 'custom' && feePending && stableFeePerGas
        ? { custom: { feeWei: stableFeePerGas, gasLimit: '1' } }
        : {})
  }
  const feeWithL1 = (amount: string) => addEvmL1FeeWei(amount, operation.l1FeeWei)
  const stationAmount = (amount: string) => inflateGasStationGasAmount(feeWithL1(amount))
  const tierCosts = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = stableTiers[tier]
      if (!amount) return []
      const cost =
        quote && stableAmount
          ? tier === selectedSpeed && !operation.feeLoading
            ? quote.estimated_freeze_usd
            : indicativeFreezeUsd(
                stationAmount(amount),
                inflateGasStationGasAmount(stableAmount),
                quote,
                nativeDecimals
              )
          : null
      return cost ? [[tier, cost]] : []
    })
  )
  const tokenCosts = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = stableTiers[tier]
      const cost =
        amount && quote ? gasTokenUsd(feeWithL1(amount), nativeDecimals, quote.price) : null
      return cost ? [[tier, cost]] : []
    })
  )
  const customCost =
    selectedSpeed === 'custom' && stableAmount
      ? payer === 'station' && quote
        ? quote.estimated_freeze_usd
        : payer === 'token' && quote
          ? gasTokenUsd(stableAmount, nativeDecimals, quote.price)
          : null
      : null
  const available = balance?.available ?? null
  const noStationBalance = available === '0'
  const insufficient = Object.fromEntries(
    [...tiers, 'custom' as const].flatMap(speed => {
      const cost = speed === 'custom' ? customCost : tierCosts[speed]
      return available != null && cost && exceedsGasStationBalance(cost, available)
        ? [[speed, true]]
        : []
    })
  )
  const tiersReady = tiers.every(tier => tierCosts[tier])
  const noneAffordableRef = useRef(false)
  const computedNoneAffordable =
    payer === 'station' &&
    available != null &&
    tiersReady &&
    tiers.every(tier => insufficient[tier])
  if (tiersReady && available != null) {
    noneAffordableRef.current = computedNoneAffordable
  }
  // Hold the last empty/rates decision until quotes are ready again.
  const noneAffordable =
    payer === 'station' &&
    (tiersReady && available != null ? computedNoneAffordable : noneAffordableRef.current)

  return (
    <div
      className="flex h-[260px] w-[254px] flex-col rounded-lg bg-[#313141] p-1 text-white shadow-xl"
      aria-label="Gas options"
    >
      <GasStationPanelTabs selected={payer} onSelect={onPayerChange} />
      {payer === 'station' ? (
        <div className="flex flex-1 flex-col">
          {noneAffordable ? (
            <>
              <GasStationPanelEmpty
                onDeposit={onDeposit}
                message={
                  available === '0'
                    ? 'No balance in the Gas Station'
                    : 'Insufficient Gas Station balance'
                }
              />
              {!noStationBalance && (
                <GasStationPanelRates
                  selected={selectedSpeed}
                  loading={loading}
                  onSelect={onSelectSpeed}
                  onEditCustom={onEditCustom}
                  canEditCustom={canEditCustom}
                  source="station"
                  stationCosts={{ ...tierCosts, ...(customCost ? { custom: customCost } : {}) }}
                  tierRates={rateByTier}
                  customFee={customFee}
                  insufficient={insufficient}
                  speeds={insufficient ? [] : ['custom']}
                />
              )}
            </>
          ) : (
            <GasStationPanelRates
              selected={selectedSpeed}
              loading={loading}
              onSelect={onSelectSpeed}
              onEditCustom={onEditCustom}
              canEditCustom={canEditCustom}
              source="station"
              stationCosts={{ ...tierCosts, ...(customCost ? { custom: customCost } : {}) }}
              tierRates={rateByTier}
              customFee={customFee}
              insufficient={insufficient}
              speeds={noStationBalance ? tiers : undefined}
            />
          )}
          {error && <p className="px-2 text-xs text-[#BCBCC8]">{error}</p>}
          {!resolvedOperation.supported && (
            <p className="px-2 text-xs text-[#BCBCC8]">Gas Station is unavailable on this chain</p>
          )}
        </div>
      ) : (
        <GasStationPanelRates
          selected={selectedSpeed}
          loading={loading}
          onSelect={onSelectSpeed}
          onEditCustom={onEditCustom}
          canEditCustom={canEditCustom}
          source="token"
          tierRates={rateByTier}
          stationCosts={{ ...tokenCosts, ...(customCost ? { custom: customCost } : {}) }}
          customFee={customFee}
        />
      )}
    </div>
  )
}
