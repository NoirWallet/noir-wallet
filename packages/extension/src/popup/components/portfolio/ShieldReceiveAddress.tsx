import { useTranslation } from '@/i18n'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { findCatalogPrice } from '@/services/tokens/catalog-price-identity'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import type { ChainDefinition } from '@/core/chains/registry'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { resolveSwapTokenIconUrl } from '@/core/chains/swap-token-catalog'
import {
  externalShieldDepositFailureMessage,
  hasExternalShieldDepositFunding,
  shouldAutoRefreshExternalShieldDeposit
} from '@/services/shield/funding/external-deposit'
import {
  getSwapQuoteFailureMessage,
  getSwapQuoteNotice,
  isSwapRouteUnavailable,
  NO_SWAP_ROUTE_NOTICE
} from '@/services/swap/swap-quote-error-message'
import type { Network } from '@/types'
import { formatSortAddress, formatShieldSymbol } from '@/lib/format'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { resolveEvmChainIconAlias } from '@/config/icons'
import { cn } from '@/lib/utils'
import { useWalletStore } from '@/store/wallet-store'
import { ReceivingAddressLayout } from '@/popup/components/account/ReceivingAddressLayout'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { NearAccessKeyUnavailableNotice } from '@/popup/components/transaction/NearAccessKeyUnavailableNotice'
import { isNearAccessKeyUnavailableMessage } from '@/popup/pages/near/access-keys/near-access-key-unavailable'
import { QuoteFeeAmount } from '@/popup/components/transaction/QuoteFeeAmount'
import { Input } from '@/popup/components/ui/input'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { ZcashFundingBadge } from '../zcash/ZcashFundingBadge'
import { ShieldProviderLogo, SHIELD_PROVIDERS } from './shield-providers'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import type { ShieldAddress } from '@/services/shield/provider-types'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView
} from '@/services/account/account-networks-client'
import {
  canPayShieldDeposit,
  defaultDepositRefundAddress,
  depositPaymentProgress,
  depositRefundAddressError,
  depositSourceAssetId,
  depositStatusLabel,
  formatDepositAmount,
  formatShieldReceiveMinimumDeposit,
  hasDepositSettlementShortfall
} from '@/services/shield/deposit-options'
import {
  externalShieldDepositClient,
  type ExternalShieldDeposit
} from '@/services/shield/funding/client'
import { buildShieldActionPath } from '@/services/shield/action-selection'
import { needsShieldHardwareTab, openShieldHardwareTab } from '@/services/hardware/wallet-tab'
import { runWalletConfirm, usesWalletSigning } from '@/services/hardware/wallet-signing'

export interface ShieldReceiveAddressProps {
  readonly provider: ShieldProvider
  readonly network: Network
  readonly account: AccountNetworksView | null
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly asset: { assetId: string; token: SwapToken; chain: ChainDefinition } | null
  readonly zcashAddress?: string
  readonly direct?: ShieldAddress
  readonly slippageBps: number
  readonly enabled: boolean
  readonly inline?: boolean
}

function chainIcon(chain: ChainDefinition): string {
  return chain.family === 'evm'
    ? resolveEvmChainIconAlias(chain.id)
    : resolveChainIconAlias(chain.family, chain.displayName)
}

function sameScope(
  record: ExternalShieldDeposit,
  network: Network,
  walletId: string,
  accountId: string
): boolean {
  return (
    record.network === network && record.keyDomainId === walletId && record.accountId === accountId
  )
}

export function ShieldReceiveAddressSkeleton() {
  const { t } = useTranslation()
  return (
    <div role="status" aria-label={t('portfolio.loadingReceive')} className="pb-5">
      <Skeleton className="mx-auto mt-14 size-[184px] rounded-xl" />
      <Skeleton className="mt-12 h-4 w-44" />
      <Skeleton className="mt-2 h-[62px] w-full rounded-xl" />
      <Skeleton className="mt-4 h-3 w-4/5" />
    </div>
  )
}

export function ShieldReceiveAddress({
  provider,
  network,
  account,
  accountCatalog,
  asset,
  zcashAddress,
  direct,
  slippageBps,
  enabled,
  inline = false
}: ShieldReceiveAddressProps) {
  const { t } = useTranslation()
  const directAddress = direct?.address ?? (provider === 'zcash-shield' ? zcashAddress : undefined)
  const copyKey = `${provider}-address`
  const hardwareShield =
    provider === 'near-confidential' && account?.walletSource.kind === 'hardware'
  const walletId = account?.walletId ?? ''
  const accountId = account?.accountId ?? ''
  const prices = useAssetPrices(network)
  const ownedRefund = defaultDepositRefundAddress(asset?.chain ?? null, account?.networks ?? [])
  const needsManualRefund =
    provider === 'near-confidential' && asset !== null && ownedRefund.length === 0
  const [manualRefund, setManualRefund] = useState('')
  const [manualRefundAssetId, setManualRefundAssetId] = useState(asset?.assetId ?? null)
  if (manualRefundAssetId !== (asset?.assetId ?? null)) {
    setManualRefundAssetId(asset?.assetId ?? null)
    setManualRefund('')
  }
  const typedRefund = manualRefundAssetId === (asset?.assetId ?? null) ? manualRefund.trim() : ''
  const [settledManualRefund, setSettledManualRefund] = useState('')
  useEffect(() => {
    if (
      !needsManualRefund ||
      !typedRefund ||
      depositRefundAddressError(typedRefund, asset?.chain ?? null)
    ) {
      setSettledManualRefund('')
      return
    }
    setSettledManualRefund(previous => (previous === typedRefund ? previous : ''))
    const timer = window.setTimeout(() => setSettledManualRefund(typedRefund), 500)
    return () => window.clearTimeout(timer)
  }, [needsManualRefund, typedRefund, asset?.chain])
  const refundAddress = needsManualRefund ? settledManualRefund : ownedRefund
  const scope = `${network}:${walletId}:${accountId}:${provider}:${asset?.assetId ?? ''}:${refundAddress}`
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const mounted = useRef(false)
  const busyRef = useRef(false)
  const pendingRequest = useRef<{ id: string; slippageBps: number } | null>(null)
  const refreshInFlight = useRef(new Map<string, Promise<ExternalShieldDeposit>>())
  const pollDelay = useRef(20_000)
  const { copyToClipboard, showToast, isCopied } = useCopyToClipboard()
  const [record, setRecord] = useState<ExternalShieldDeposit | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)
  const [showRefundInfo, setShowRefundInfo] = useState(false)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    setRecord(null)
    setOpen(false)
    setError(null)
    setCheckError(null)
    setChecked(false)
    pendingRequest.current = null
  }, [scope])

  const currentRecord =
    record &&
    provider === 'near-confidential' &&
    sameScope(record, network, walletId, accountId) &&
    record.source.assetId === asset?.assetId
      ? record
      : null
  const payment = currentRecord ? depositPaymentProgress(currentRecord, now) : null
  const canPay = payment?.canPay ?? false
  const appFeeBps =
    currentRecord &&
    'quoteAppFeeBps' in currentRecord &&
    typeof currentRecord.quoteAppFeeBps === 'number'
      ? currentRecord.quoteAppFeeBps
      : 0
  const sourceAssetId = asset ? depositSourceAssetId(asset.token, asset.chain) : null
  const nearReady =
    provider === 'near-confidential' &&
    network === 'mainnet' &&
    account !== null &&
    asset !== null &&
    sourceAssetId !== null &&
    sourceAssetId === asset.assetId
  const canGenerate =
    enabled &&
    Boolean(walletId && accountId) &&
    (Boolean(directAddress) ||
      (nearReady && !depositRefundAddressError(refundAddress, asset?.chain ?? null)))
  const manualRefundError =
    needsManualRefund && typedRefund
      ? depositRefundAddressError(typedRefund, asset?.chain ?? null)
      : null
  const refundPlaceholder =
    asset?.chain.family === 'near'
      ? t('portfolio.refundPlaceholderNear')
      : asset?.chain.family === 'zcash'
        ? t('portfolio.refundPlaceholderZcash')
        : asset?.chain.family === 'solana'
          ? t('portfolio.refundPlaceholderSolana')
          : t('portfolio.refundPlaceholderEvm')
  const refundField = needsManualRefund ? (
    <div className={inline ? 'mt-5 w-full' : 'mb-3 w-full'}>
      <div className="flex items-center gap-1 text-sm text-muted">
        <label htmlFor="shield-receive-refund">{t('swap.refundAddress')}</label>
        <button
          type="button"
          aria-label={t('portfolio.aboutRefund')}
          aria-expanded={showRefundInfo}
          title={t('portfolio.aboutRefund')}
          onClick={() => setShowRefundInfo(value => !value)}
          className="wallet-interactive flex size-5 items-center justify-center rounded-full"
        >
          <Icon icon="lucide:circle-help" width={15} height={15} />
        </button>
      </div>
      <Input
        id="shield-receive-refund"
        className="mt-2 h-11 rounded-lg"
        value={manualRefund}
        placeholder={refundPlaceholder}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={manualRefundError ? true : undefined}
        onChange={event => setManualRefund(event.target.value)}
      />
      {showRefundInfo && <p className="mt-2 text-xs text-muted">{t('portfolio.refundInfo')}</p>}
      {manualRefundError && <p className="mt-2 text-xs text-danger">{manualRefundError}</p>}
    </div>
  ) : null

  const refreshRecord = useCallback((depositId: string, force: boolean) => {
    const existing = refreshInFlight.current.get(depositId)
    if (existing) {
      return force
        ? existing.then(
            () => externalShieldDepositClient.refresh(depositId, true),
            () => externalShieldDepositClient.refresh(depositId, true)
          )
        : existing
    }
    const request = externalShieldDepositClient.refresh(depositId, force).finally(() => {
      if (refreshInFlight.current.get(depositId) === request)
        refreshInFlight.current.delete(depositId)
    })
    refreshInFlight.current.set(depositId, request)
    return request
  }, [])

  const visible = inline || open
  useEffect(() => {
    if (!visible || !currentRecord) return
    const timer = window.setInterval(
      () => setNow(Date.now()),
      currentRecord.phase === 'awaiting-payment' ? 10_000 : 20_000
    )
    return () => window.clearInterval(timer)
  }, [visible, currentRecord?.depositId, currentRecord?.phase])

  useEffect(() => {
    if (!visible || !currentRecord || !shouldAutoRefreshExternalShieldDeposit(currentRecord)) return
    const depositId = currentRecord.depositId
    const requestScope = scope
    let active = true
    let timeout: number | undefined
    pollDelay.current = 20_000
    const poll = () => {
      if (!active || !shouldAutoRefreshExternalShieldDeposit(currentRecord, Date.now())) return
      void refreshRecord(depositId, false)
        .then(updated => {
          pollDelay.current = 20_000
          if (
            active &&
            mounted.current &&
            scopeRef.current === requestScope &&
            updated.depositId === depositId &&
            sameScope(updated, network, walletId, accountId)
          )
            setRecord(previous =>
              previous?.depositId === depositId && previous.updatedAt <= updated.updatedAt
                ? updated
                : previous
            )
        })
        .catch(() => {
          pollDelay.current = Math.min(pollDelay.current * 2, 120_000)
        })
        .finally(() => {
          if (active) timeout = window.setTimeout(poll, pollDelay.current)
        })
    }
    timeout = window.setTimeout(poll, pollDelay.current)
    return () => {
      active = false
      if (timeout !== undefined) window.clearTimeout(timeout)
    }
  }, [visible, currentRecord?.depositId, currentRecord?.phase, scope, refreshRecord])

  const createAddress = async (newAddress = false) => {
    if (busyRef.current || !canGenerate) return
    if (needsShieldHardwareTab(hardwareShield)) {
      busyRef.current = true
      setBusy(true)
      setError(null)
      try {
        await openShieldHardwareTab(
          buildShieldActionPath('receive', {
            account,
            assetId: asset?.assetId,
            provider
          })
        )
      } catch {
        setError(t('portfolio.openWalletFailed'))
      } finally {
        busyRef.current = false
        setBusy(false)
      }
      return
    }
    setError(null)
    if (directAddress) {
      setOpen(true)
      return
    }
    if (!asset || !sourceAssetId || !account) return
    if (currentRecord && !newAddress) {
      setOpen(true)
      return
    }
    if (newAddress) {
      setRecord(null)
      setCheckError(null)
      setChecked(false)
      pendingRequest.current = null
    }
    const requestScope = scope
    const requestWallet = useWalletStore.getState()
    const requestId =
      pendingRequest.current?.slippageBps === slippageBps
        ? pendingRequest.current.id
        : crypto.randomUUID()
    pendingRequest.current = { id: requestId, slippageBps }
    busyRef.current = true
    setBusy(true)
    try {
      const createDeposit = () =>
        externalShieldDepositClient.create({
          network,
          keyDomainId: walletId,
          accountId,
          source: {
            chainId: asset.chain.id,
            chainName: asset.chain.displayName,
            assetId: sourceAssetId,
            protocolAssetId: asset.token.assetId
          },
          refundAddress: refundAddress.trim(),
          slippageBps,
          requestId
        })
      const created = await runWalletConfirm(
        hardwareShield && usesWalletSigning(account?.walletSource),
        createDeposit
      )
      const currentWallet = useWalletStore.getState()
      if (
        !mounted.current ||
        scopeRef.current !== requestScope ||
        currentWallet.currentNetwork !== network ||
        currentWallet.currentWalletId !== requestWallet.currentWalletId ||
        currentWallet.currentAccountId !== requestWallet.currentAccountId
      )
        return
      if (
        !sameScope(created, network, walletId, accountId) ||
        created.source.assetId !== sourceAssetId ||
        created.source.protocolAssetId !== asset.token.assetId ||
        created.slippageBps !== slippageBps
      )
        throw new Error('Receiving address scope mismatch')
      setRecord(created)
      setNow(Date.now())
      setOpen(true)
      pendingRequest.current = null
    } catch (cause) {
      if (mounted.current && scopeRef.current === requestScope) {
        const depositMessage = externalShieldDepositFailureMessage(cause)
        const quoteFailure =
          (cause as { depositStage?: unknown } | null)?.depositStage === 'quote' ||
          isSwapRouteUnavailable(cause)
        setError(
          depositMessage === 'Enter a NEAR account'
            ? depositMessage
            : quoteFailure
              ? getSwapQuoteFailureMessage(cause) || depositMessage
              : depositMessage
        )
      }
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const createInlineAddress = useEffectEvent(() => {
    if (!error) void createAddress()
  })
  useEffect(() => {
    if (inline && canGenerate && provider === 'near-confidential' && !hardwareShield && !busy)
      createInlineAddress()
  }, [inline, canGenerate, provider, hardwareShield, scope, busy])

  const checkStatus = async () => {
    if (!currentRecord || refreshing) return
    const depositId = currentRecord.depositId
    const requestScope = scope
    setRefreshing(true)
    setChecked(false)
    setCheckError(null)
    try {
      const updated = await refreshRecord(depositId, true)
      if (!mounted.current || scopeRef.current !== requestScope || !visible) return
      if (updated.depositId !== depositId || !sameScope(updated, network, walletId, accountId))
        throw new Error('Deposit status response scope mismatch')
      setRecord(previous =>
        previous?.depositId === depositId && previous.updatedAt <= updated.updatedAt
          ? updated
          : previous
      )
      setNow(Date.now())
      setChecked(true)
    } catch {
      if (mounted.current && scopeRef.current === requestScope)
        setCheckError(t('portfolio.checkFailed'))
    } finally {
      if (mounted.current && scopeRef.current === requestScope) setRefreshing(false)
    }
  }

  const refundAccount = currentRecord
    ? accountCatalog?.accounts.find(candidate =>
        candidate.networks.some(
          item =>
            item.chain.id === currentRecord.source.chainId &&
            (item.privateExecutionAddress?.toLowerCase() ===
              currentRecord.refundAddress.toLowerCase() ||
              item.addresses.some(
                address =>
                  address.value === currentRecord.refundAddress ||
                  (item.chain.family === 'evm' &&
                    address.value.toLowerCase() === currentRecord.refundAddress.toLowerCase())
              ))
        )
      )
    : undefined
  const refundNetwork = refundAccount?.networks.find(
    item => item.chain.id === currentRecord?.source.chainId
  )
  const refundIsPrivate =
    Boolean(currentRecord) &&
    refundNetwork?.privateExecutionAddress?.toLowerCase() ===
      currentRecord?.refundAddress.toLowerCase()
  const sourceChain = asset && asset.chain.id === currentRecord?.source.chainId ? asset.chain : null
  const symbol = formatShieldSymbol(currentRecord?.sourceSymbol ?? direct?.symbol ?? 'ZEC')
  const displayNetwork =
    currentRecord?.source.chainName ??
    direct?.chain.displayName ??
    account?.networks.find(item => item.chain.family === 'zcash')?.chain.displayName ??
    'Zcash'
  const receiveWarning = t('portfolio.receiveWarning', { symbol, network: displayNetwork })
  const catalogPriceUsd = asset
    ? findCatalogPrice(prices, asset.token, network, 'confidential')?.priceUsd
    : undefined
  const exactAmount =
    currentRecord && currentRecord.amountMode !== 'minimum'
      ? formatDepositAmount(currentRecord.amountRaw, currentRecord.sourceDecimals)
      : null
  const paymentRequirement =
    currentRecord && canPay && !payment?.hasDeposit
      ? currentRecord.amountMode === 'minimum'
        ? formatShieldReceiveMinimumDeposit(currentRecord, catalogPriceUsd, symbol, t)
        : exactAmount === null
          ? t('portfolio.amountUnavailable')
          : t('portfolio.exactDeposit', { amount: exactAmount, symbol })
      : null
  const inlineWarning = (
    <div className="mt-4 flex items-start gap-2 text-xs leading-4 text-muted">
      <Icon icon="lucide:circle-alert" width={24} className="shrink-0" aria-hidden="true" />
      <p>{receiveWarning}</p>
    </div>
  )

  const statusAction = currentRecord && (
    <button
      type="button"
      aria-label={t('portfolio.checkDeposit')}
      title={t('portfolio.checkDeposit')}
      onClick={() => void checkStatus()}
      disabled={refreshing}
      aria-busy={refreshing || undefined}
      className="wallet-interactive flex size-8 items-center justify-center rounded-lg text-wallet-secondary hover:bg-wallet-selected focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-45"
    >
      <Icon
        icon="lucide:scan-search"
        width={17}
        height={17}
        className={refreshing ? 'animate-spin' : undefined}
      />
    </button>
  )
  const addressContent = (
    <ReceivingAddressLayout
      onClose={inline ? undefined : () => setOpen(false)}
      qrSize={inline ? 154 : 160}
      qrClassName={inline ? 'mt-14 rounded-xl p-[15px]' : undefined}
      headerAction={statusAction}
      identity={
        inline ? undefined : (
          <div className="flex flex-col items-center gap-4">
            <div className="flex items-center gap-5">
              {currentRecord ? (
                <TokenIcon
                  assetId={currentRecord.source.assetId}
                  symbol={symbol}
                  icon={asset ? resolveSwapTokenIconUrl(asset.token) : undefined}
                  blockchain={sourceChain ? chainIcon(sourceChain) : undefined}
                  size={40}
                />
              ) : (
                <TokenIcon
                  symbol={symbol}
                  nativeChain={direct ? chainIcon(direct.chain) : 'zcash'}
                  blockchain={direct ? chainIcon(direct.chain) : 'zcash'}
                  size={40}
                />
              )}
              <Icon icon="lucide:arrow-right" width={20} className="text-muted" />
              <ShieldProviderLogo provider={provider} size={40} />
            </div>
            <p className="text-center text-base text-muted">
              {symbol} on {SHIELD_PROVIDERS[provider].name}
            </p>
          </div>
        )
      }
      beforeQr={
        !inline && paymentRequirement ? (
          <p className="text-center text-base font-medium">{paymentRequirement}</p>
        ) : undefined
      }
      qrValue={currentRecord ? (canPay ? currentRecord.depositAddress : undefined) : directAddress}
      qrLabel={
        currentRecord
          ? t('portfolio.oneTimeQr')
          : provider === 'zcash-shield'
            ? t('portfolio.zcashQr')
            : t('portfolio.receiveAddress')
      }
      warning={
        !inline &&
        (!currentRecord || canPay) && <TransactionNotice tone="warning" message={receiveWarning} />
      }
    >
      {currentRecord ? (
        <div className={inline && canPay ? 'mt-12 w-full text-sm' : 'mt-7 w-full text-sm'}>
          {canPay && (
            <>
              <p
                className="text-warning"
                title={t('portfolio.validUntil', {
                  time: new Date(currentRecord.expiresAt).toLocaleString()
                })}
              >
                {t('portfolio.oneTimeAddress')}
              </p>
              <div
                className={cn(
                  'mt-2 flex items-center gap-2',
                  inline
                    ? 'min-h-[62px] rounded-xl bg-accent px-4'
                    : 'min-h-12 rounded-lg bg-wallet-surface px-3'
                )}
              >
                <span
                  className={cn('min-w-0 flex-1 truncate', !inline && 'font-mono')}
                  title={currentRecord.depositAddress}
                >
                  {formatSortAddress(currentRecord.depositAddress)}
                </span>
                <button
                  type="button"
                  aria-label={t('common.copyAddress')}
                  disabled={!canPayShieldDeposit(currentRecord, now)}
                  onClick={() => {
                    if (canPayShieldDeposit(currentRecord, Date.now()))
                      void copyToClipboard(
                        currentRecord.depositAddress,
                        `deposit-address:${currentRecord.depositId}`
                      )
                  }}
                  className="wallet-interactive flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-wallet-selected px-3 disabled:opacity-45"
                >
                  <CopyFeedbackIcon
                    copied={isCopied(`deposit-address:${currentRecord.depositId}`)}
                    width={14}
                  />
                  {isCopied(`deposit-address:${currentRecord.depositId}`)
                    ? t('common.copied')
                    : t('common.copy')}
                </button>
              </div>
              {currentRecord.depositMemo && (
                <div className="mt-2 flex min-h-11 items-center gap-2 rounded-lg bg-wallet-surface px-3">
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-xs"
                    title={currentRecord.depositMemo}
                  >
                    {t('activity.memo')}: {currentRecord.depositMemo}
                  </span>
                  <button
                    type="button"
                    aria-label={t('portfolio.copyMemo')}
                    disabled={!canPayShieldDeposit(currentRecord, now)}
                    onClick={() => {
                      if (
                        currentRecord.depositMemo &&
                        canPayShieldDeposit(currentRecord, Date.now())
                      )
                        void copyToClipboard(
                          currentRecord.depositMemo,
                          `deposit-memo:${currentRecord.depositId}`
                        )
                    }}
                    className="wallet-interactive flex h-8 shrink-0 items-center gap-1 rounded-lg bg-wallet-selected px-2 disabled:opacity-45"
                  >
                    <CopyFeedbackIcon
                      copied={isCopied(`deposit-memo:${currentRecord.depositId}`)}
                      width={14}
                    />
                    {isCopied(`deposit-memo:${currentRecord.depositId}`)
                      ? t('common.copied')
                      : t('common.copy')}
                  </button>
                </div>
              )}
              {inline && inlineWarning}
              {inline && paymentRequirement && (
                <p className="mt-2 pl-8 text-xs text-muted">{paymentRequirement}</p>
              )}
            </>
          )}
          <div
            className={cn(
              'mt-6 items-start justify-between gap-3',
              inline && canPay && !payment?.hasDeposit ? 'hidden' : 'flex'
            )}
          >
            <span className="flex shrink-0 items-center gap-1 text-muted">
              {t('swap.refundAddress')}
              <button
                type="button"
                aria-label={t('portfolio.aboutRefund')}
                aria-expanded={showRefundInfo}
                title={t('portfolio.aboutRefund')}
                onClick={() => setShowRefundInfo(value => !value)}
                className="wallet-interactive flex size-5 items-center justify-center rounded-full"
              >
                <Icon icon="lucide:circle-help" width={15} height={15} />
              </button>
            </span>
            <span className="min-w-0 text-right">
              {refundAccount && (
                <span className="flex items-center justify-end gap-2">
                  <span className="truncate">{refundAccount.accountDisplayName}</span>
                  {!refundIsPrivate && refundNetwork?.chain.family === 'zcash' ? (
                    <ZcashFundingBadge address={currentRecord.refundAddress} />
                  ) : (
                    <span className="shrink-0 text-xs text-muted">
                      {refundIsPrivate ? 'Incognito' : t('portfolio.public')}
                    </span>
                  )}
                </span>
              )}
              <span
                className="mt-1 block truncate font-mono text-xs text-muted"
                title={currentRecord.refundAddress}
              >
                {formatSortAddress(currentRecord.refundAddress)}
              </span>
            </span>
          </div>
          {showRefundInfo && (!inline || !canPay || payment?.hasDeposit) && (
            <p className="mt-2 text-xs text-muted">{t('portfolio.refundInfo')}</p>
          )}
          {canPay && appFeeBps > 0 && currentRecord.amountMode !== 'minimum' && (
            <p className="mt-2 flex justify-between gap-3 text-xs">
              <span className="text-muted">{t('send.fee')}</span>
              <span className="text-right">
                <QuoteFeeAmount
                  sourceAmountRaw={currentRecord.amountRaw}
                  decimals={currentRecord.sourceDecimals}
                  symbol={symbol}
                  bps={appFeeBps}
                />
              </span>
            </p>
          )}
          {(!canPay || payment?.hasDeposit) && (
            <div className="mt-5 flex items-center justify-between gap-3">
              <h2
                role="status"
                className={`text-base font-medium ${hasDepositSettlementShortfall(currentRecord) ? 'text-warning' : ''}`}
              >
                {depositStatusLabel(currentRecord, now, t)}
              </h2>
              <button
                type="button"
                onClick={() => {
                  if (inline) void createAddress(true)
                  else {
                    setRecord(null)
                    setOpen(false)
                    setError(null)
                    pendingRequest.current = null
                  }
                }}
                className="wallet-interactive text-sm text-primary hover:underline"
              >
                {t('portfolio.newAddress')}
              </button>
            </div>
          )}
          {currentRecord.phase === 'awaiting-payment' &&
            hasExternalShieldDepositFunding(currentRecord) &&
            now >= currentRecord.expiresAt && (
              <p role="status" className="mt-1 text-xs text-muted">
                {t('portfolio.paymentClosed')}
              </p>
            )}
          {(!canPay || payment?.hasDeposit || currentRecord.settledOutputRaw) && (
            <div className="mt-5 space-y-2 border-t border-white/10 pt-4">
              {!canPay && (
                <p className="flex justify-between gap-4">
                  <span className="text-muted">{t('send.amount')}</span>
                  <span className="break-all text-right">
                    {formatDepositAmount(
                      payment?.paymentAmountRaw ?? currentRecord.amountRaw,
                      currentRecord.sourceDecimals
                    ) ?? '-'}{' '}
                    {symbol}
                  </span>
                </p>
              )}
              {payment?.hasDeposit && currentRecord.phase === 'awaiting-payment' && (
                <>
                  <p className="flex justify-between gap-4">
                    <span className="text-muted">{t('portfolio.deposited')}</span>
                    <span className="break-all text-right">
                      {formatDepositAmount(
                        currentRecord.depositedAmountRaw ?? '0',
                        currentRecord.sourceDecimals
                      ) ?? '-'}{' '}
                      {symbol}
                    </span>
                  </p>
                  <p className="flex justify-between gap-4">
                    <span className="text-muted">{t('portfolio.remaining')}</span>
                    <span className="break-all text-right">
                      {formatDepositAmount(payment.remainingRaw, currentRecord.sourceDecimals) ??
                        '-'}{' '}
                      {symbol}
                    </span>
                  </p>
                </>
              )}
              {!canPay && (
                <>
                  <p className="flex justify-between gap-4">
                    <span className="text-muted">{t('swap.estimatedReceive')}</span>
                    <span className="break-all text-right">
                      {formatDepositAmount(
                        currentRecord.expectedOutputRaw,
                        currentRecord.sourceDecimals
                      ) ?? '-'}{' '}
                      {symbol}
                    </span>
                  </p>
                  <p className="flex justify-between gap-4">
                    <span className="text-muted">{t('swap.minimumReceive')}</span>
                    <span className="break-all text-right">
                      {formatDepositAmount(
                        currentRecord.minimumOutputRaw,
                        currentRecord.sourceDecimals
                      ) ?? '-'}{' '}
                      {symbol}
                    </span>
                  </p>
                </>
              )}
              {currentRecord.settledOutputRaw && (
                <p className="flex justify-between gap-4">
                  <span className="text-muted">{t('portfolio.receivedAmount')}</span>
                  <span className="break-all text-right">
                    {formatDepositAmount(
                      currentRecord.settledOutputRaw,
                      currentRecord.sourceDecimals
                    ) ?? '-'}{' '}
                    {symbol}
                  </span>
                </p>
              )}
            </div>
          )}
          {checked && (
            <p role="status" className="mt-3 text-xs text-muted">
              {t('portfolio.checked', { status: depositStatusLabel(currentRecord, now, t) })}
            </p>
          )}
          <TransactionNotice
            message={checkError}
            onRetry={checkError ? () => void checkStatus() : undefined}
            retrying={refreshing}
            className="mt-3"
          />
          {inline && (!canPay || payment?.hasDeposit) && statusAction && (
            <div className="mt-2 flex justify-end">{statusAction}</div>
          )}
        </div>
      ) : (
        <div className={inline ? 'mt-12 w-full' : 'mt-8 w-full'}>
          <p className="mb-2 text-base text-muted">{t('portfolio.receiveAddress')}</p>
          <div className="flex min-h-12 items-center gap-2 rounded-lg bg-wallet-surface px-3">
            <span className="min-w-0 flex-1 truncate font-mono text-sm" title={directAddress}>
              {directAddress ? formatSortAddress(directAddress) : ''}
            </span>
            <button
              type="button"
              aria-label={t('portfolio.copyNetworkAddress', {
                network: SHIELD_PROVIDERS[provider].name
              })}
              disabled={!directAddress}
              onClick={() => directAddress && void copyToClipboard(directAddress, copyKey)}
              className="wallet-interactive flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-wallet-selected px-3 disabled:opacity-45"
            >
              <CopyFeedbackIcon copied={isCopied(copyKey)} width={16} />
              {isCopied(copyKey) ? t('common.copied') : t('common.copy')}
            </button>
          </div>
          {inline && inlineWarning}
        </div>
      )}
    </ReceivingAddressLayout>
  )

  if (inline) {
    return (
      <>
        {refundField}
        {currentRecord || directAddress ? (
          addressContent
        ) : canGenerate && hardwareShield && !error ? (
          <button
            type="button"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void createAddress()}
            className="wallet-interactive mt-5 h-11 w-full rounded-lg bg-primary text-sm font-medium text-background enabled:hover:brightness-110 enabled:active:brightness-95 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-45"
          >
            {busy
              ? t('portfolio.generating')
              : needsShieldHardwareTab(hardwareShield)
                ? t('portfolio.openWalletTab')
                : t('portfolio.generateQr')}
          </button>
        ) : !error && canGenerate ? (
          <ShieldReceiveAddressSkeleton />
        ) : needsManualRefund && !error && !manualRefundError ? null : (
          <div className="mt-5">
            {isNearAccessKeyUnavailableMessage(error) ? (
              <NearAccessKeyUnavailableNotice message={error} />
            ) : error ? (
              <TransactionNotice
                message={getSwapQuoteNotice(error, t) ?? error}
                tone={error === NO_SWAP_ROUTE_NOTICE ? 'muted' : 'warning'}
                onRetry={() => void createAddress()}
                retrying={busy}
              />
            ) : (
              <TransactionNotice tone="muted" message={t('portfolio.noReceiveAddress')} />
            )}
          </div>
        )}
        <CopyToast show={showToast} />
      </>
    )
  }

  return (
    <>
      {refundField}
      <button
        type="button"
        disabled={!canGenerate || busy}
        aria-busy={busy || undefined}
        onClick={() => void createAddress()}
        className="wallet-interactive h-11 w-full rounded-lg bg-primary text-sm font-medium text-background enabled:hover:brightness-110 enabled:active:brightness-95 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-45"
      >
        {busy ? t('portfolio.generating') : t('portfolio.generateQr')}
      </button>
      {isNearAccessKeyUnavailableMessage(error) ? (
        <NearAccessKeyUnavailableNotice message={error} className="mt-2" />
      ) : error ? (
        <TransactionNotice
          message={getSwapQuoteNotice(error, t) ?? error}
          className="mt-2"
          tone={error === NO_SWAP_ROUTE_NOTICE ? 'muted' : 'error'}
        />
      ) : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          position="bottom"
          showCloseButton={false}
          scroll="body"
          className="gap-0 p-0"
        >
          <DialogTitle className="sr-only">{t('portfolio.receiveAddress')}</DialogTitle>
          <DialogDescription className="sr-only">{t('portfolio.addressAndQr')}</DialogDescription>
          {addressContent}
        </DialogContent>
      </Dialog>
      <CopyToast show={showToast} />
    </>
  )
}
