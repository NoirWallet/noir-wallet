import { useRef } from 'react'
import { useTranslation } from '@/i18n'
import { GasStationPanelRates } from './components/rates'
import { GasStationPanelEmpty } from './components/empty'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { GasStationPanelTabs } from './components/tabs'
import { createGasStationQuote, type GasStationQuoteTarget } from '@/services/gas-station/operation'
import { useGasFundingPreview } from './use-funding-preview'
import { addEvmL1FeeWei } from '@/infrastructure/chains/evm'
import {
  exceedsGasStationBalance,
  gasTokenUsd,
  referenceTierFreezeUsd
} from '@/services/gas-station/fee-display'

export interface GasStationFeeView {
  readonly selectedSpeed: 'low' | 'standard' | 'fast' | 'custom'
  readonly onSelectSpeed: (speed: 'low' | 'standard' | 'fast') => void | Promise<void>
  readonly onEditCustom: () => void
  readonly canEditCustom: boolean
  readonly tierAmounts: Partial<Record<'low' | 'standard' | 'fast', string>>
  readonly tierRateAmounts?: Partial<Record<'low' | 'standard' | 'fast', string>>
  /** NEAR token-tab gas budget. Station quotes still use `tierAmounts`. */
  readonly tokenAmountRaw?: string | null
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
  stationOnly = false,
  onPayerChange,
  onDeposit,
  appearance = 'wallet'
}: {
  operation: GasStationQuoteTarget
  balanceScope: string | null
  fee: GasStationFeeView
  payer: 'token' | 'station'
  stationOnly?: boolean
  onPayerChange: (payer: 'token' | 'station') => void
  onDeposit: () => void
  appearance?: 'wallet' | 'approval'
}) {
  const { t } = useTranslation()
  const {
    selectedSpeed,
    onSelectSpeed,
    onEditCustom,
    canEditCustom,
    tierAmounts,
    tierRateAmounts,
    tokenAmountRaw,
    gasLimit,
    selectedFeePerGasWei,
    nativeDecimals,
    customFee
  } = fee
  const feePending = operation.feeLoading
  const nearChain = operation.chainId.startsWith('near:')
  const visibleTiers = nearChain ? (['standard'] as const) : tiers
  const stableTiers = feePending ? {} : tierAmounts
  const stableRateTiers = feePending ? {} : (tierRateAmounts ?? tierAmounts)
  const stableGasLimit = feePending ? null : gasLimit
  const stableFeePerGas = feePending ? null : selectedFeePerGasWei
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
  const standardAmount = stableTiers.standard
  const { quote, error, loading } = useGasFundingPreview({
    ...resolvedOperation,
    amount: standardAmount
      ? addEvmL1FeeWei(standardAmount, operation.l1FeeWei)
      : resolvedOperation.amount,
    feeLoading: operation.feeLoading
  })
  const tierRates = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = stableRateTiers[tier]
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
  const tierCosts = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = stableTiers[tier]
      const cost =
        quote && standardAmount && amount
          ? referenceTierFreezeUsd(
              amount,
              standardAmount,
              operation.l1FeeWei,
              quote,
              nativeDecimals
            )
          : null
      return cost ? [[tier, cost]] : []
    })
  )
  const tokenCosts = Object.fromEntries(
    tiers.flatMap(tier => {
      const amount = tokenAmountRaw ?? stableTiers[tier]
      const cost =
        amount && quote ? gasTokenUsd(feeWithL1(amount), nativeDecimals, quote.price) : null
      return cost ? [[tier, cost]] : []
    })
  )
  const customCost =
    selectedSpeed === 'custom' && operation.amount && quote
      ? payer === 'station' && standardAmount
        ? referenceTierFreezeUsd(
            operation.amount,
            standardAmount,
            operation.l1FeeWei,
            quote,
            nativeDecimals
          )
        : payer === 'token'
          ? gasTokenUsd(operation.amount, nativeDecimals, quote.price)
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
  const tiersReady = visibleTiers.every(tier => tierCosts[tier])
  const noneAffordableRef = useRef(false)
  const computedNoneAffordable =
    payer === 'station' &&
    available != null &&
    tiersReady &&
    visibleTiers.every(tier => insufficient[tier])
  if (tiersReady && available != null) {
    noneAffordableRef.current = computedNoneAffordable
  }
  // Hold the last empty/rates decision until quotes are ready again.
  const noneAffordable =
    payer === 'station' &&
    (tiersReady && available != null ? computedNoneAffordable : noneAffordableRef.current)

  return (
    <div
      className={`flex w-[254px] flex-col rounded-lg p-1 shadow-xl ${
        appearance === 'approval'
          ? 'border border-border bg-card text-foreground'
          : 'bg-[#313141] text-white'
      } ${nearChain ? 'h-auto' : 'h-[260px]'}`}
      aria-label={t('gasStation.gasOptions')}
    >
      <GasStationPanelTabs
        selected={payer}
        stationOnly={stationOnly}
        onSelect={onPayerChange}
        appearance={appearance}
      />
      {payer === 'station' ? (
        <div className="flex flex-1 flex-col">
          {noneAffordable ? (
            <>
              <GasStationPanelEmpty
                onDeposit={onDeposit}
                appearance={appearance}
                message={
                  available === '0'
                    ? t('gasStation.noStationBalance')
                    : t('gasStation.insufficientStationBalance')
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
                  speeds={nearChain || insufficient ? [] : ['custom']}
                  appearance={appearance}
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
              speeds={nearChain ? visibleTiers : noStationBalance ? tiers : undefined}
              appearance={appearance}
            />
          )}
          {error && (
            <p
              className={`px-2 text-xs ${appearance === 'approval' ? 'text-muted' : 'text-[#BCBCC8]'}`}
            >
              {error}
            </p>
          )}
          {!resolvedOperation.supported && (
            <p
              className={`px-2 text-xs ${appearance === 'approval' ? 'text-muted' : 'text-[#BCBCC8]'}`}
            >
              {t('gasStation.unavailableOnChain')}
            </p>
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
          speeds={nearChain ? visibleTiers : undefined}
          appearance={appearance}
        />
      )}
    </div>
  )
}
