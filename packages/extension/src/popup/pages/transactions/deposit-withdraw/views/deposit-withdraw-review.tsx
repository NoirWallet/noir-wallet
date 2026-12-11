import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { shieldNoRouteNotice, type DepositWithdrawModel } from '../deposit-withdraw-model'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { ShieldProviderLogo } from '@/popup/components/portfolio/shield-providers'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { TransactionReviewParty } from '@/popup/components/transaction/TransactionReviewParty'
import { TransactionReviewView } from '@/popup/components/transaction/TransactionReviewView'
import { formatBaseUnitAmount, formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { formatMoveReviewFiatValue } from '../utils/deposit-withdraw-view-model'
import { formatShieldQuoteTime, shieldQuoteFeeRaw } from '@/popup/pages/shield/model/transfer'
import { formatSymbol } from '@/lib/format'
import { previewReviewedConfidentialDepositFeeTiers } from '@/popup/pages/shield/client/confidential-funding-client'
import { resolveChainIconAlias } from '@/lib/chain-icon'

export function DepositWithdrawReview({ model }: { readonly model: DepositWithdrawModel }) {
  const {
    activeShieldReview,
    selected,
    preparedShield,
    targetAsset,
    actionLabel,
    symbol,
    fixedDirection,
    accountName,
    from,
    to,
    evmMoveFee,
    scopeStillCurrent,
    changeShieldFee,
    cancellingShield,
    confirmingShield,
    confirmUncertain,
    preparingShield,
    shieldError,
    feeRefresh,
    submittingShield,
    cancelShieldReview,
    confirmShield
  } = model
  if (!activeShieldReview || !selected) return null
  const moveReviewFiatValue = formatMoveReviewFiatValue(
    activeShieldReview.sourceAmountRaw,
    selected.asset.metadata.decimals,
    preparedShield?.sourcePriceUsd
  )
  const output = formatBaseUnitAmount(
    activeShieldReview.expectedOutputRaw,
    targetAsset?.asset.metadata.decimals ?? selected.asset.metadata.decimals
  )
  const minimum = formatBaseUnitAmount(
    activeShieldReview.minimumOutputRaw,
    targetAsset?.asset.metadata.decimals ?? selected.asset.metadata.decimals
  )
  const quoteFeeRaw =
    targetAsset && targetAsset.asset.metadata.decimals !== selected.asset.metadata.decimals
      ? null
      : shieldQuoteFeeRaw(activeShieldReview)
  const routeFee =
    quoteFeeRaw !== null && BigInt(quoteFeeRaw) > 0n
      ? formatBaseUnitDecimalAmount(quoteFeeRaw, selected.asset.metadata.decimals)
      : null
  const appFeeBps = activeShieldReview.quoteAppFeeBps ?? 0
  const quoteFee =
    routeFee !== null || appFeeBps > 0 ? (
      <QuoteFeeAmount
        sourceAmountRaw={activeShieldReview.sourceAmountRaw}
        decimals={selected.asset.metadata.decimals}
        symbol={symbol}
        bps={appFeeBps}
        fallbackAmount={routeFee}
      />
    ) : null
  const networkFee = activeShieldReview.sourceNetworkFee
  return (
    <div className="page-container">
      <TransactionReviewView
        variant="figma"
        title={`Confirm ${actionLabel}`}
        asset={{
          assetId: selected.asset.asset.id,
          symbol,
          icon: selected.asset.metadata.iconUrl,
          blockchain: resolveChainIconAlias(
            selected.chain.chain.family,
            selected.chain.chain.displayName,
            selected.chain.chain.id
          )
        }}
        amount={formatBaseUnitDecimalAmount(
          activeShieldReview.sourceAmountRaw,
          selected.asset.metadata.decimals
        )}
        fiatValue={moveReviewFiatValue}
        network={selected.chain.chain.displayName}
        rows={[
          ...(fixedDirection === 'shield'
            ? [
                {
                  label: 'Provider',
                  content: (
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldProviderLogo provider="near-confidential" size={16} /> Confidential
                    </span>
                  )
                }
              ]
            : []),
          {
            label: 'From',
            content: (
              <TransactionReviewParty
                accountName={accountName}
                domain={from}
                confidential={from === 'shield'}
                address={from === 'shield' ? undefined : activeShieldReview.sourceAddress}
                chain={selected.chain.chain}
              />
            )
          },
          {
            label: 'To',
            content: (
              <TransactionReviewParty
                accountName={accountName}
                domain={to}
                confidential={to === 'shield'}
                address={to === 'shield' ? undefined : activeShieldReview.destinationAddress}
                chain={targetAsset?.chain.chain ?? selected.chain.chain}
              />
            )
          },
          {
            label: 'Estimated receive',
            content: (
              <AmountDisplay
                value={output}
                symbol={targetAsset ? formatSymbol(targetAsset.asset.metadata.symbol) : symbol}
              />
            )
          },
          {
            label: 'Minimum receive',
            content: (
              <AmountDisplay
                value={minimum}
                symbol={targetAsset ? formatSymbol(targetAsset.asset.metadata.symbol) : symbol}
              />
            )
          },
          ...(Number.isSafeInteger(activeShieldReview.quoteTimeEstimateSeconds) &&
          (activeShieldReview.quoteTimeEstimateSeconds ?? 0) > 0
            ? [
                {
                  label: 'Estimated time',
                  content: formatShieldQuoteTime(activeShieldReview.quoteTimeEstimateSeconds!)
                }
              ]
            : []),
          ...(activeShieldReview.operation === 'cluster'
            ? [{ label: 'Split transfers', content: `${activeShieldReview.withdrawCount}` }]
            : []),
          ...(quoteFee ? [{ label: 'Fee', content: quoteFee }] : []),
          ...(networkFee
            ? [
                {
                  label: 'Network fee',
                  content: activeShieldReview.sourceEvmFee ? (
                    <NetworkFeeTierPicker
                      chainFamily="evm"
                      tier={evmMoveFee.kind === 'tier' ? evmMoveFee.tier : 'standard'}
                      selection={evmMoveFee}
                      feeModel={
                        activeShieldReview.sourceEvmFee.transactionType === 'legacy'
                          ? 'legacy'
                          : 'eip1559'
                      }
                      customDefaults={{
                        gasLimit: activeShieldReview.sourceEvmFee.gasLimit,
                        maxFeePerGasWei: activeShieldReview.sourceEvmFee.maxFeePerGasWei ?? '0',
                        maxPriorityFeePerGasWei:
                          activeShieldReview.sourceEvmFee.maxPriorityFeePerGasWei ?? '0',
                        gasPriceWei: activeShieldReview.sourceEvmFee.gasPriceWei
                      }}
                      amount={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                      symbol={formatSymbol(networkFee.symbol)}
                      loadTierPreviews={() =>
                        scopeStillCurrent()
                          ? previewReviewedConfidentialDepositFeeTiers(
                              activeShieldReview,
                              selected.asset.asset.id,
                              evmMoveFee.kind === 'tier' ? evmMoveFee.tier : undefined
                            )
                          : Promise.resolve({})
                      }
                      onTierChange={tier => changeShieldFee({ kind: 'tier', tier })}
                      onSelectionChange={changeShieldFee}
                      disabled={
                        cancellingShield || confirmingShield || confirmUncertain || preparingShield
                      }
                    />
                  ) : (
                    <AmountDisplay
                      value={formatBaseUnitAmount(networkFee.raw, networkFee.decimals)}
                      symbol={formatSymbol(networkFee.symbol)}
                      profile="fee"
                    />
                  )
                }
              ]
            : [])
        ]}
        error={
          shieldError ? (
            <TransactionNotice
              className="mt-3"
              message={shieldError}
              tone={
                shieldError === shieldNoRouteNotice ? 'muted' : feeRefresh ? 'warning' : 'error'
              }
              retrying={cancellingShield || preparingShield}
              onRetry={
                feeRefresh
                  ? () => void changeShieldFee(feeRefresh.selection).catch(() => {})
                  : undefined
              }
            />
          ) : undefined
        }
        confirmLabel={confirmUncertain ? 'Check status' : actionLabel}
        confirming={confirmingShield}
        submitting={submittingShield}
        cancelDisabled={cancellingShield}
        confirmDisabled={
          !scopeStillCurrent() ||
          cancellingShield ||
          preparingShield ||
          feeRefresh !== null ||
          (!confirmUncertain && activeShieldReview.expiresAt <= Date.now())
        }
        onCancel={() => void cancelShieldReview()}
        onConfirm={() => void confirmShield()}
      />
    </div>
  )
}
