import {
  BalanceTransferAccountCard,
  BalanceTransferAccounts,
  BalanceTransferAmount
} from '@/popup/components/transaction/BalanceTransferFields'
import { Button } from '@/popup/components/ui/button'
import type { DepositWithdrawModel } from '../deposit-withdraw-model'
import { MethodCard } from '../components/method-card'
import { NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES } from '@/services/clients/near-intents/constants'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import type { ReactNode } from 'react'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { shieldNoRouteNotice } from '../deposit-withdraw-model'
import { cn } from '@/lib/utils'
import { formatBalanceTransferFee } from '@/popup/services/balance-transfer-estimate'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { formatSymbol } from '@/lib/format'
import { normalizePrivateBalanceTransferInput } from '@/popup/services/private-balance-transfer'
import { previewClusterNetworkFeeTiers } from '@/services/shield/popup/confidential-funding-client'
import { resolveChainIconAlias } from '@/lib/chain-icon'

export function DepositWithdrawInput({
  model,
  assetControl,
  receiveAccounts,
  openFixedProvider
}: {
  readonly model: DepositWithdrawModel
  readonly assetControl: ReactNode
  readonly receiveAccounts: ReactNode
  readonly openFixedProvider: (() => void) | undefined
}) {
  const {
    sourceBalance,
    from,
    currentShieldBalances,
    loadingShieldBalances,
    currentAmount,
    selected,
    userEditedMove,
    setSelectedAssetId,
    setAmount,
    setMaxSelected,
    handleMax,
    maxSelected,
    maxLoading,
    maxDisabled,
    maximumRaw,
    receiveEntry,
    walletMode,
    fixedDirection,
    fixedSide,
    destination,
    crossChainPrivateTransfer,
    privateTransferDestination,
    setDestinationAssetId,
    setFrom,
    to,
    setTo,
    symbol,
    accountName,
    addressFor,
    networkIcon,
    setAssetPickerOpen,
    canPickAccountSide,
    openDomainPicker,
    targetAddress,
    targetAsset,
    canSelectTargetNetwork,
    setNetworkPickerOpen,
    pendingAssetHint,
    loadState,
    shieldPair,
    clusterSelected,
    shieldAmountState,
    showClusterMethod,
    showDirectMethod,
    clusterUnavailable,
    blockIntentWithdraw,
    effective,
    clusterMinimumError,
    clusterEstimate,
    canEstimateMethods,
    clusterEstimateWithFee,
    userPickedMethod,
    setMethod,
    methodAvailable,
    directUnavailable,
    directEstimate,
    clusterNetworkFee,
    clusterQuoted,
    evmMoveFee,
    scopeStillCurrent,
    buildClusterPreviewRequest,
    estimateAmountRaw,
    setEvmMoveFee,
    setShieldError,
    portfolio,
    refreshPortfolio,
    transferError,
    shieldError,
    activeShieldReview,
    showGenericEstimateError,
    setRetry,
    connectShieldRequired,
    shieldConnecting,
    fundingRoute,
    canReviewShield,
    canReview,
    preparingShield,
    shieldConnection,
    clusterPair,
    method,
    selectedEstimate,
    connectShield,
    openShieldReview,
    review,
    actionLabel
  } = model
  return (
    <>
      <div className="page-content flex min-h-0 flex-col !px-4 !pb-2 !pt-3">
        <BalanceTransferAmount
          asset={assetControl}
          balance={sourceBalance}
          balanceLoading={from === 'shield' && !currentShieldBalances && loadingShieldBalances}
          amount={{
            id: 'transfer-amount',
            label: 'Transfer amount',
            value: currentAmount,
            disabled: !selected,
            onChange: value => {
              const next = normalizePrivateBalanceTransferInput(value)
              if (next !== null) {
                userEditedMove.current = true
                if (selected) setSelectedAssetId(selected.asset.asset.id)
                setAmount(next)
                setMaxSelected(false)
              }
            }
          }}
          max={{
            onClick: handleMax,
            selected: maxSelected,
            loading: maxLoading,
            disabled: !selected || maxDisabled || maximumRaw === '0' || maxLoading
          }}
        />
        {receiveEntry ? (
          receiveAccounts
        ) : (
          <BalanceTransferAccounts
            className="mt-3 shrink-0"
            privateMode={walletMode === 'private'}
            disabled={!selected}
            onReverse={
              fixedDirection || fixedSide
                ? undefined
                : () => {
                    userEditedMove.current = true
                    if (from === 'shield' && destination)
                      setSelectedAssetId(destination.asset.asset.id)
                    else if (crossChainPrivateTransfer && privateTransferDestination)
                      setSelectedAssetId(privateTransferDestination.asset.asset.id)
                    else if (selected) setSelectedAssetId(selected.asset.asset.id)
                    setDestinationAssetId(null)
                    setFrom(to)
                    setTo(from)
                    setAmount('')
                    setMaxSelected(false)
                  }
            }
            source={
              <BalanceTransferAccountCard
                label="From"
                accountName={accountName}
                domain={from}
                address={addressFor(from)}
                networkName={selected?.chain.chain.displayName ?? ''}
                network={from === 'shield' ? 'near' : networkIcon}
                onNetworkClick={fixedDirection ? undefined : () => setAssetPickerOpen(true)}
                onAccountClick={
                  fixedDirection
                    ? from === 'shield'
                      ? openFixedProvider
                      : canPickAccountSide('from')
                        ? () => openDomainPicker('from')
                        : undefined
                    : fixedSide === 'from'
                      ? undefined
                      : () => openDomainPicker('from')
                }
                provider={from === 'shield' ? 'near-confidential' : null}
                disabled={!selected}
              />
            }
            destination={
              <BalanceTransferAccountCard
                label="To"
                accountName={accountName}
                domain={to}
                address={to === 'shield' ? '' : targetAddress}
                networkName={
                  targetAsset?.chain.chain.displayName ??
                  (crossChainPrivateTransfer ? 'Select network' : undefined)
                }
                network={
                  targetAsset
                    ? resolveChainIconAlias(
                        targetAsset.chain.chain.family,
                        targetAsset.chain.chain.displayName,
                        targetAsset.chain.chain.id
                      )
                    : networkIcon
                }
                onNetworkClick={
                  canSelectTargetNetwork ? () => setNetworkPickerOpen(true) : undefined
                }
                showNetwork={to !== 'shield'}
                onAccountClick={
                  to === 'shield' && fixedDirection
                    ? openFixedProvider
                    : canPickAccountSide('to')
                      ? () => openDomainPicker('to')
                      : undefined
                }
                provider={to === 'shield' ? 'near-confidential' : null}
                disabled={!selected}
              />
            }
          />
        )}
        {!selected && !pendingAssetHint && loadState !== 'loading' && loadState !== 'error' && (
          <p role="status" className="mt-3 text-center text-sm text-muted">
            No transferable assets
          </p>
        )}
        {shieldPair && !clusterSelected && selected && shieldAmountState?.amountRaw && (
          <div className="mt-3 flex justify-between gap-3 border-t border-border/60 pt-3 text-xs">
            <span className="text-muted">Fee</span>
            <span className="text-right">
              <QuoteFeeAmount
                sourceAmountRaw={shieldAmountState.amountRaw}
                decimals={selected.asset.metadata.decimals}
                symbol={symbol}
                bps={NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES[0]?.fee}
              />
            </span>
          </div>
        )}
        {(showClusterMethod || showDirectMethod) && (
          <div
            role="radiogroup"
            aria-label="Transfer method"
            className={cn(
              'mt-auto grid shrink-0 gap-2.5 pt-4',
              showClusterMethod && showDirectMethod ? 'grid-cols-2' : 'grid-cols-1'
            )}
          >
            {showClusterMethod && (
              <MethodCard
                title="Cluster"
                detail="Multiple transactions"
                recommended
                selected={clusterSelected}
                disabled={clusterUnavailable}
                unavailableReason={clusterMinimumError}
                estimate={clusterEstimate.value}
                loading={canEstimateMethods && clusterEstimate.loading}
                fee={formatBalanceTransferFee(clusterEstimateWithFee, selected?.asset ?? null)}
                onClick={() => {
                  userPickedMethod.current = true
                  setMethod('cluster')
                }}
              />
            )}
            {showDirectMethod && (
              <MethodCard
                title="Directly"
                detail="One transaction"
                recommended={false}
                selected={!clusterSelected}
                disabled={!methodAvailable || directUnavailable}
                estimate={directEstimate.value}
                loading={canEstimateMethods && methodAvailable && directEstimate.loading}
                fee={formatBalanceTransferFee(directEstimate.value, selected?.asset ?? null)}
                onClick={() => {
                  userPickedMethod.current = true
                  setMethod('directly')
                }}
              />
            )}
          </div>
        )}
        {blockIntentWithdraw ? (
          <NearKeyUnsupportedHint
            className="pt-3"
            walletId={effective?.walletId}
            accountId={effective?.accountId}
          />
        ) : null}
        {clusterSelected &&
          selected?.chain.chain.family === 'evm' &&
          clusterNetworkFee &&
          clusterQuoted &&
          evmMoveFee.kind !== 'tier' && (
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-border/60 pt-3 text-xs">
              <span className="text-muted">Network fee</span>
              <NetworkFeeTierPicker
                chainFamily="evm"
                tier="standard"
                selection={evmMoveFee}
                feeModel={evmMoveFee.kind === 'legacy' ? 'legacy' : 'eip1559'}
                amount={formatBaseUnitAmount(clusterNetworkFee.raw, clusterNetworkFee.decimals)}
                symbol={formatSymbol(clusterNetworkFee.symbol)}
                loadTierPreviews={() =>
                  scopeStillCurrent()
                    ? previewClusterNetworkFeeTiers(buildClusterPreviewRequest(estimateAmountRaw!))
                    : Promise.resolve({})
                }
                onTierChange={tier => {
                  setEvmMoveFee({ kind: 'tier', tier })
                  setShieldError(null)
                }}
                onSelectionChange={next => {
                  setEvmMoveFee(next)
                  setShieldError(null)
                }}
              />
            </div>
          )}
        {loadState === 'error' && !portfolio ? (
          <TransactionNotice
            className="mt-2"
            message="Assets could not be loaded."
            onRetry={() => void refreshPortfolio(true, { forceDiscovery: true })}
          />
        ) : transferError ? (
          <TransactionNotice className="mt-2" message={transferError} tone="warning" />
        ) : shieldError && !activeShieldReview ? (
          <TransactionNotice
            className="mt-2"
            message={shieldError}
            tone={shieldError === shieldNoRouteNotice ? 'muted' : 'error'}
          />
        ) : showGenericEstimateError ? (
          <TransactionNotice
            className="mt-2"
            message="Transfer estimate unavailable."
            onRetry={() => setRetry(value => value + 1)}
          />
        ) : null}
      </div>
      <div className="page-footer">
        <Button
          size="wallet"
          className="w-full"
          disabled={
            connectShieldRequired
              ? shieldConnecting
              : fundingRoute
                ? !canReviewShield || preparingShield
                : !canReview
          }
          isLoading={
            preparingShield ||
            ((shieldPair || connectShieldRequired) &&
              from === 'shield' &&
              (shieldConnecting || shieldConnection === 'checking')) ||
            (!transferError &&
              clusterPair &&
              (clusterSelected || method === 'directly') &&
              selectedEstimate.loading) ||
            (crossChainPrivateTransfer && directEstimate.loading)
          }
          onClick={connectShieldRequired ? connectShield : fundingRoute ? openShieldReview : review}
        >
          {connectShieldRequired
            ? 'Connect'
            : clusterSelected
              ? `Review ${actionLabel}`
              : actionLabel}
        </Button>
      </div>
    </>
  )
}
