import { AssetSelectorDialogs } from './asset-selector-dialogs'
import {
  BalanceTransferAccountCard,
  BalanceTransferAmount
} from '@/popup/components/transaction/BalanceTransferFields'
import { DepositWithdrawActivity } from './deposit-withdraw-activity'
import { DepositWithdrawInput } from './deposit-withdraw-input'
import type { DepositWithdrawModel } from '../deposit-withdraw-model'
import { DepositWithdrawReview } from './deposit-withdraw-review'
import { DomainPickerDialog } from './domain-picker-dialog'
import { Icon } from '@iconify/react'
import { NativeZcashMoveForm } from './native-zcash-move-form'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { ShieldReceiveAddress } from '@/popup/components/portfolio/ShieldReceiveAddress'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { formatSymbol } from '@/lib/format'
import { needsShieldHardwareTab } from '@/popup/pages/shield/client/hardware-tab'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { shieldFundsPath } from '@/popup/pages/shield/model/funds-route'
import { useDepositWithdrawCatalog } from '../hooks/use-deposit-withdraw-catalog'
import { useDepositWithdrawQuote } from '../hooks/use-deposit-withdraw-quote'
import { useDepositWithdrawSelection } from '../hooks/use-deposit-withdraw-selection'
import { useDepositWithdrawSession } from '../hooks/use-deposit-withdraw-session'
import { useDepositWithdrawShieldReview } from '../hooks/use-deposit-withdraw-shield-review'
import type { ShieldFundsFormProps } from '@/popup/pages/shield/model/funds-route'

export function DepositWithdrawForm({
  receiveEntry,
  fixedShield
}: {
  readonly receiveEntry: boolean
  readonly fixedShield?: ShieldFundsFormProps
}) {
  const session = useDepositWithdrawSession({ receiveEntry, fixedShield })
  const catalogState = useDepositWithdrawCatalog(session)
  const selection = useDepositWithdrawSelection(session, catalogState)
  const quote = useDepositWithdrawQuote(session, catalogState, selection)
  const shield = useDepositWithdrawShieldReview(session, catalogState, selection, quote)
  const model: DepositWithdrawModel = {
    ...session,
    ...catalogState,
    ...selection,
    ...quote,
    ...shield
  }
  const {
    shieldActivity,
    draftScope,
    scopeKey,
    activeShieldReview,
    selected,
    receiveZec,
    fixedZec,
    externalAsset,
    pendingAssetHint,
    receiveAssetId,
    fixedAssetId,
    selectedAssetId,
    networkIcon,
    setAssetPickerOpen,
    loadState,
    accountName,
    shieldedZecReceive,
    receiveSource,
    zcashReceiveAddress,
    zcashPublicAddress,
    addressFor,
    from,
    openDomainPicker,
    externalReceive,
    setProviderPickerOpen,
    receiveProvider,
    nativeReceive,
    zcashAssetId,
    currentWalletId,
    currentAccountId,
    fixedDirection,
    fixedZecForm,
    fixedProvider,
    fixedAvailableProviders,
    fixedZcashSelfTransfer,
    to,
    shieldPair,
    eligible,
    hardwareShield,
    params,
    location,
    actionLabel,
    goBack,
    walletMode,
    nativeReceiveState,
    exitForm,
    busy,
    preparingShield,
    confirmingShield,
    shieldSlippageBps,
    scopeStillCurrent,
    setShieldError,
    setShieldSlippageBps,
    symbol,
    fixedZcashSource,
    setNativeReceiveState,
    fixedActionLabel,
    slippageBps,
    receiveFundingSource,
    currentNetwork,
    activeAccount,
    catalog,
    effective
  } = model

  if (shieldActivity && draftScope === scopeKey) {
    return <DepositWithdrawActivity model={model} />
  }
  if (activeShieldReview && selected && draftScope === scopeKey) {
    return <DepositWithdrawReview model={model} />
  }

  const assetSymbol =
    receiveZec || fixedZec
      ? 'ZEC'
      : symbol || formatSymbol(externalAsset?.token.symbol ?? pendingAssetHint?.symbol)
  const assetIcon = (
    <TokenIcon
      assetId={
        selected?.asset.asset.id ?? receiveAssetId ?? fixedAssetId ?? selectedAssetId ?? undefined
      }
      symbol={assetSymbol}
      icon={selected?.asset.metadata.iconUrl ?? pendingAssetHint?.iconUrl}
      nativeChain={receiveZec || fixedZec ? 'zcash' : undefined}
      blockchain={
        receiveZec || fixedZec
          ? 'zec'
          : externalAsset
            ? resolveChainIconAlias(
                externalAsset.chain.family,
                externalAsset.chain.displayName,
                externalAsset.chain.id
              )
            : networkIcon
      }
      size={26}
    />
  )
  const assetControl = (
    <button
      type="button"
      onClick={() => setAssetPickerOpen(true)}
      disabled={!receiveEntry && !selected && !fixedZec && loadState === 'loading'}
      className="wallet-interactive flex h-9 max-w-full items-center gap-2 rounded-full bg-card px-2 text-base font-medium leading-[21px] hover:bg-wallet-selected active:brightness-95 focus-visible:outline-2 focus-visible:outline-primary"
      aria-label="Select transfer asset"
    >
      {assetSymbol ? assetIcon : <Icon icon="lucide:coins" width={20} height={20} />}
      <span className="max-w-32 truncate">
        {assetSymbol || (loadState === 'loading' ? '…' : 'Select asset')}
      </span>
      <Icon icon="lucide:chevron-down" width={14} height={14} />
    </button>
  )
  const receiveAccounts = receiveEntry && (
    <div className="mt-3 space-y-2.5">
      <BalanceTransferAccountCard
        label="From"
        accountName={accountName}
        domain={shieldedZecReceive ? 'shield' : receiveSource === 'private' ? 'private' : 'public'}
        transparent={receiveZec && !shieldedZecReceive}
        address={
          receiveZec
            ? ((shieldedZecReceive ? zcashReceiveAddress : zcashPublicAddress) ?? '')
            : addressFor(from)
        }
        networkName=""
        network={networkIcon}
        onNetworkClick={() => setAssetPickerOpen(true)}
        onAccountClick={() => openDomainPicker('from')}
        external={externalReceive}
        provider={shieldedZecReceive ? 'zcash-shield' : null}
      />
      <BalanceTransferAccountCard
        label="To"
        accountName={accountName}
        domain="shield"
        address=""
        networkName=""
        network="near"
        onNetworkClick={() => setAssetPickerOpen(true)}
        onAccountClick={() => setProviderPickerOpen(true)}
        provider={receiveProvider}
      />
    </div>
  )
  const nativeRetryPath =
    nativeReceive &&
    receiveProvider &&
    `/receive?${new URLSearchParams({
      mode: 'shield',
      provider: receiveProvider,
      from: shieldedZecReceive ? 'zcash-shield' : 'public',
      assetId: zcashAssetId,
      walletId: currentWalletId ?? '',
      accountId: currentAccountId ?? ''
    })}`
  const fixedNativeRetryPath =
    fixedDirection && fixedZecForm && fixedProvider && fixedAvailableProviders[fixedProvider]
      ? shieldFundsPath(fixedDirection, zcashAssetId, fixedProvider)
      : null
  const showNativeMove = Boolean(nativeRetryPath || fixedNativeRetryPath)
  const canChooseFixedProvider =
    fixedAvailableProviders['zcash-shield'] && fixedAvailableProviders['near-confidential']
  const openFixedProvider = canChooseFixedProvider ? () => setProviderPickerOpen(true) : undefined
  const fixedZecAccounts = fixedZecForm && (
    <div className="mt-3 space-y-2.5">
      <BalanceTransferAccountCard
        label="From"
        accountName={accountName}
        domain={from}
        transparent={from === 'public'}
        address={
          fixedZcashSelfTransfer?.fromAddress ??
          (from === 'public' ? (zcashPublicAddress ?? '') : '')
        }
        network="zcash"
        provider={from === 'shield' ? 'zcash-shield' : null}
        onAccountClick={from === 'shield' ? openFixedProvider : undefined}
      />
      <BalanceTransferAccountCard
        label="To"
        accountName={accountName}
        domain={to}
        transparent={to === 'public'}
        address={
          fixedProvider === 'near-confidential' ? '' : (fixedZcashSelfTransfer?.toAddress ?? '')
        }
        network={fixedProvider === 'near-confidential' ? 'near' : 'zcash'}
        provider={to === 'shield' ? fixedProvider : null}
        onAccountClick={to === 'shield' ? openFixedProvider : undefined}
      />
    </div>
  )
  const shieldHasQuote = fixedDirection === 'shield' && fixedProvider === 'near-confidential'

  if (shieldPair && eligible && !showNativeMove && needsShieldHardwareTab(hardwareShield)) {
    const nextParams = new URLSearchParams(params)
    nextParams.set('from', from)
    nextParams.set('to', to)
    if (selected) nextParams.set('assetId', selected.asset.asset.id)
    nextParams.set('provider', 'near-confidential')
    const pathname = fixedDirection ? `/${fixedDirection}` : location.pathname
    return (
      <div className="page-container" data-wallet-mode="shield">
        <PageHeader title={actionLabel} showBack onBack={fixedShield?.onBack ?? goBack} />
        <ShieldHardwareTabNotice path={`${pathname}?${nextParams}`} />
      </div>
    )
  }

  return (
    <div className="page-container" data-wallet-mode={receiveEntry ? 'public' : walletMode}>
      {(!showNativeMove || !nativeReceiveState.reviewing) && (
        <PageHeader
          title={
            receiveEntry
              ? 'Receive'
              : fixedDirection
                ? actionLabel
                : to === 'private'
                  ? 'Deposit to Incognito'
                  : from === 'private'
                    ? 'Withdraw from Incognito'
                    : actionLabel
          }
          showBack
          onBack={exitForm}
          backDisabled={
            Boolean(fixedDirection && busy) || (showNativeMove && nativeReceiveState.busy)
          }
          rightContent={
            (
              fixedDirection
                ? shieldHasQuote
                : !receiveEntry || receiveProvider === 'near-confidential'
            ) ? (
              <SwapSettingsButton
                disabled={preparingShield || confirmingShield || nativeReceiveState.busy}
                shieldDraft={
                  shieldHasQuote
                    ? {
                        slippageBps: shieldSlippageBps,
                        onChange: next => {
                          if (!scopeStillCurrent()) return
                          setShieldError(null)
                          setShieldSlippageBps(next)
                        }
                      }
                    : undefined
                }
              />
            ) : undefined
          }
        />
      )}
      {fixedNativeRetryPath ? (
        <NativeZcashMoveForm
          key={`${scopeKey}:${fixedDirection}:${fixedProvider}`}
          destination={
            fixedProvider === 'near-confidential'
              ? 'confidential'
              : fixedDirection === 'unshield'
                ? 'transparent'
                : 'shielded'
          }
          fundingSource={fixedZcashSource}
          retryPath={fixedNativeRetryPath}
          asset={assetControl}
          accounts={fixedZecAccounts}
          onStateChange={setNativeReceiveState}
          actionLabel={fixedActionLabel}
          slippageBps={shieldHasQuote ? shieldSlippageBps : undefined}
          resultReturnPath={
            fixedShield?.onBack ? location.pathname + location.search : '/?domain=shield'
          }
        />
      ) : nativeRetryPath ? (
        <NativeZcashMoveForm
          key={`${receiveProvider}:${receiveFundingSource}`}
          destination={receiveProvider === 'zcash-shield' ? 'shielded' : 'confidential'}
          fundingSource={receiveFundingSource}
          retryPath={nativeRetryPath}
          asset={assetControl}
          accounts={receiveAccounts}
          onStateChange={setNativeReceiveState}
        />
      ) : externalReceive ? (
        <>
          <div className="page-content flex min-h-0 flex-col !px-4 !pb-2 !pt-3">
            <BalanceTransferAmount asset={assetControl} />
            {receiveAccounts}
          </div>
          <div className="page-footer">
            <ShieldReceiveAddress
              key={`${scopeKey}:${receiveProvider}:${receiveAssetId}`}
              provider={receiveProvider ?? 'near-confidential'}
              network={currentNetwork}
              account={activeAccount}
              accountCatalog={catalog}
              asset={externalAsset}
              zcashAddress={zcashReceiveAddress}
              slippageBps={slippageBps}
              enabled={Boolean(effective && receiveProvider)}
            />
          </div>
        </>
      ) : (
        <DepositWithdrawInput
          model={model}
          assetControl={assetControl}
          receiveAccounts={receiveAccounts}
          openFixedProvider={openFixedProvider}
        />
      )}

      <AssetSelectorDialogs model={model} />
      <DomainPickerDialog model={model} canChooseFixedProvider={canChooseFixedProvider} />
    </div>
  )
}
