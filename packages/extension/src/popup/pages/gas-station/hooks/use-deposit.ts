import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { getZcashChainId } from '@/core/chains/registry'
import Big from '@/lib/big'
import {
  formatBaseUnitDecimalAmount,
  isAmountDraft,
  parseDisplayUnitAmount,
  parsePositiveDisplayUnitAmount
} from '@/lib/number-format'
import type { QuoteParams, QuoteResult, SwapToken } from '@/core/services/intents-api'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { Network } from '@/types'
import type { GasStationDepositTarget } from '@/store/gas-station-store'
import type { AccountNetworksCatalogView } from '@/popup/services/account-networks-client'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { gasStationApi } from '../api/popup-client'
import {
  ensureGasStationAddressBound,
  ensureGasStationDepositRefundBound,
  resolveGasStationPrimaryZecCreditAddress,
  resolveGasStationZcashQuoteViewer,
  resolveGasStationZecBindingAddress
} from '../ensure-binding'
import { useChains } from './use-chains'
import { findAssetPrice } from '@/core/prices'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { toast } from '@/store/toast-store'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { readGasStationAccountIdentitySync } from '../account-scope'
import { useGasStationAccountScope } from './use-gas-station-account-scope'
import {
  gasStationBalanceScope,
  selectGasStationDepositTarget,
  useGasStationChainStore
} from '@/store/gas-station-store'
import {
  quoteDepositTransferClient,
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution
} from '@/popup/services/quote-deposit-transfer-client'
import {
  approveGasStationDepositSend,
  isBroadcastGasStationDeposit,
  prepareGasStationDepositSend,
  rejectGasStationDepositSend,
  type GasStationDepositSource,
  type PreparedDepositSend
} from '../deposit-modal/send'
import {
  DEPOSIT_USD_DECIMALS,
  listDepositAssets,
  resolveDepositTokenAmount,
  tokenToUsd,
  usdToToken,
  type DepositAsset
} from '../deposit-modal/deposit-assets'
import {
  gasStationDepositIntentKey,
  isCurrentGasStationDepositIntent,
  type GasStationDepositIntent
} from '../deposit-modal/intent'
import {
  fetchGasStationDepositQuote,
  gasStationPrimaryNeedsZecDepositCredit,
  resolveGasStationDepositGasCredit,
  resolveGasStationDepositOrigin,
  resolveGasStationDepositPair,
  resolveGasStationDepositZcashRefund,
  resolveGasStationZcashDepositSource
} from '../deposit-modal/quote'
import {
  estimateGasStationNativeDepositMaximum,
  gasStationDepositPaysFeeFromNativeAsset,
  provisionalGasStationZcashDepositMaximumRaw
} from '../deposit-modal/maximum'

interface UseDepositOptions {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}

export function useDeposit({ open, onOpenChange, onUpdate }: UseDepositOptions) {
  const { t } = useTranslation()
  const { sendTransaction } = useTransaction()
  const feeTier = useSettingsStore(state => state.feeTier)
  const [amount, setAmount] = useState('')
  const [amountUnit, setAmountUnit] = useState<'usd' | 'token'>('usd')
  const [selectedAmount, setSelectedAmount] = useState<string | null>(null)
  const [maxSelected, setMaxSelected] = useState(false)
  const [frozenMaxRaw, setFrozenMaxRaw] = useState<string | null>(null)
  const [maxEstimating, setMaxEstimating] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selectedAsset, setSelectedAsset] = useState<{
    asset: DepositAsset
    walletId: string
    accountId: string
    context: string
  } | null>(null)
  const {
    network,
    walletId,
    accountId,
    activeAccount,
    catalog: accountCatalog,
    contextChanging,
    loading: accountCatalogLoading,
    catalogLoading,
    error: accountCatalogError
  } = useGasStationAccountScope()
  const validScope =
    !contextChanging &&
    !accountCatalogLoading &&
    !catalogLoading &&
    !accountCatalogError &&
    activeAccount?.walletId === walletId &&
    activeAccount?.accountId === accountId
  const selectedInContext = selectedAsset?.context === `${network}:${walletId}:${accountId}`
  const portfolioWalletId =
    validScope && open ? (selectedInContext ? selectedAsset.walletId : walletId) : null
  const portfolioAccountId =
    validScope && open ? (selectedInContext ? selectedAsset.accountId : accountId) : null
  const portfolio = usePortfolioSnapshot(portfolioWalletId, portfolioAccountId, {
    enabled: open && validScope,
    refreshConfidential: false
  })
  const zcash = useZcashBalance(network, portfolioWalletId, portfolioAccountId)
  const prices = useAssetPrices(network, open, { kind: 'assets' })
  const { chains } = useChains(gasStationApi)
  const depositTarget = useGasStationChainStore(state =>
    selectGasStationDepositTarget(state, network)
  )
  const [preparedSend, setPreparedSend] = useState<PreparedDepositSend | null>(null)
  const [preparedKey, setPreparedKey] = useState<string | null>(null)
  const preparedRef = useRef<PreparedDepositSend | null>(null)
  const quoteRequestRef = useRef<{
    key: string
    controller: AbortController
    timer: number
  } | null>(null)
  const quoteFetchRef = useRef<{
    assetId: string
    network: Network
    portfolio: PortfolioReadModel
    catalog: readonly SwapToken[]
    target: GasStationDepositTarget
    amount: string
    availableRaw: string
    refundTo: string
    creditAccount: {
      chainFamily: 'evm' | 'solana' | 'near' | 'zec'
      address: string
    }
    accountCatalog: AccountNetworksCatalogView | null
    family: string
    fundingSource: DepositAsset['fundingSource']
    viewer: NonNullable<QuoteParams['viewer']>
    quoteInputKey: string
  } | null>(null)
  const busyRef = useRef(false)
  const maxEstimateRef = useRef(0)
  const openRef = useRef(open)
  openRef.current = open
  const amountRef = useRef('')
  const selectedAssetRef = useRef<typeof selectedAsset>(null)
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  // Post-submit warnings must survive a later quote refresh of the same amount.
  const keepSendErrorRef = useRef(false)
  const sendErrorAmountRef = useRef<string | null>(null)
  const [pendingReport, setPendingReport] = useState<{
    address: string
    scope: string
  } | null>(null)
  const [catalog, setCatalog] = useState<
    readonly import('@/core/services/intents-api').SwapToken[]
  >([])
  const [receiveTargets, setReceiveTargets] = useState<{
    scope: string
    targets: Awaited<ReturnType<typeof receiveTargetsClient.getAdditionalTargets>>
  } | null>(null)
  const [quoteState, setQuoteState] = useState<{
    key: string
    amount: string
    quote: QuoteResult
  } | null>(null)
  const [quoteLoadingKey, setQuoteLoadingKey] = useState<string | null>(null)
  const [quoteError, setQuoteError] = useState<{ key: string; message: string } | null>(null)
  const [failedQuoteInputKey, setFailedQuoteInputKey] = useState<string | null>(null)
  const [zcashViewer, setZcashViewer] = useState<NonNullable<QuoteParams['viewer']> | null>(null)
  const [zecCreditAddress, setZecCreditAddress] = useState<string | null>(null)
  const assets = listDepositAssets(validScope ? portfolio.model : null, {
    network,
    zcash,
    source: selectedAsset?.asset.fundingSource
  })
  const asset = selectedAsset
    ? validScope && selectedInContext
      ? (assets.find(
          item =>
            item.assetId === selectedAsset.asset.assetId &&
            item.fundingSource === selectedAsset.asset.fundingSource
        ) ?? null)
      : null
    : (assets.find(
        item =>
          item.available !== '0' &&
          item.chainId !== getZcashChainId(network) &&
          portfolio.model &&
          catalog.length > 0 &&
          resolveGasStationDepositOrigin({
            assetId: item.assetId,
            network,
            portfolio: portfolio.model,
            catalog,
            requireFresh: false
          })
      ) ?? null)
  const price = asset ? (findAssetPrice(prices, asset.assetId)?.priceUsd ?? null) : null
  const amountDecimals = amountUnit === 'usd' ? DEPOSIT_USD_DECIMALS : (asset?.decimals ?? 18)
  const amountDraft = isAmountDraft(amount, amountDecimals) ? amount : null
  const nativeFeeMaxAsset = Boolean(asset && gasStationDepositPaysFeeFromNativeAsset(asset))
  const zcashMaxAsset = Boolean(
    asset &&
    asset.chainId === getZcashChainId(network) &&
    (asset.fundingSource === 'transparent' || asset.fundingSource === 'shielded')
  )
  let sourceAvailableRaw: string | null = null
  if (asset) {
    try {
      sourceAvailableRaw = parseDisplayUnitAmount(asset.available, asset.decimals)
    } catch {
      sourceAvailableRaw = null
    }
  }
  const tokenAmount = asset
    ? maxSelected
      ? nativeFeeMaxAsset
        ? frozenMaxRaw
          ? formatBaseUnitDecimalAmount(frozenMaxRaw, asset.decimals)
          : null
        : resolveDepositTokenAmount(asset.available, asset.decimals)
      : amountDraft !== null
        ? amountUnit === 'token'
          ? resolveDepositTokenAmount(amountDraft, asset.decimals)
          : usdToToken(amountDraft || '0', price, asset.decimals)
        : null
    : null
  const usdAmount =
    amountUnit === 'usd'
      ? amountDraft
      : tokenAmount === null
        ? null
        : tokenToUsd(tokenAmount, price)
  const selectedWalletId = selectedInContext ? selectedAsset!.walletId : walletId
  const selectedAccountId = selectedInContext ? selectedAsset!.accountId : accountId
  const scope =
    validScope && selectedWalletId && selectedAccountId
      ? gasStationBalanceScope(network, selectedWalletId, selectedAccountId)
      : null
  const ownedSelection =
    !selectedAsset ||
    (selectedInContext &&
      selectedAsset.walletId === walletId &&
      selectedAsset.accountId === accountId)
  const pairInput =
    ownedSelection && asset && portfolio.model && depositTarget && catalog.length
      ? {
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          target: depositTarget
        }
      : null
  // Route matching can ignore freshness so a stale balance still counts as quote-ready.
  const routePair = pairInput
    ? resolveGasStationDepositPair({ ...pairInput, requireFresh: false })
    : null
  const zcashRefund = resolveGasStationDepositZcashRefund(
    activeAccount,
    network,
    asset?.fundingSource
  )
  const target =
    receiveTargets?.scope === scope
      ? receiveTargets.targets?.targets.find(item => item.chain.id === asset?.chainId)
      : null
  const family = zcashRefund ? 'zcash' : target?.chain.family
  const refundTo = zcashRefund ?? (target && target.kind === family ? target.address : '')
  const normalizedRefund = family === 'evm' || family === 'near' ? refundTo.toLowerCase() : refundTo
  const catalogCredit =
    family === 'evm' || family === 'solana' || family === 'near' || family === 'zcash'
      ? resolveGasStationDepositGasCredit(accountCatalog, family, asset?.chainId ?? '')
      : null
  const needsZecCredit = Boolean(
    (family === 'evm' || family === 'solana' || family === 'near' || family === 'zcash') &&
    !catalogCredit &&
    gasStationPrimaryNeedsZecDepositCredit(accountCatalog, family, asset?.chainId ?? '')
  )
  const creditAccount = catalogCredit
    ? catalogCredit
    : needsZecCredit && zecCreditAddress
      ? { chainFamily: 'zec' as const, address: zecCreditAddress }
      : null
  const viewer =
    family === 'zcash'
      ? zcashViewer
      : family === 'evm' || family === 'solana' || family === 'near'
        ? {
            chainFamily: family,
            walletAddress: normalizedRefund,
            signingMode: 'public' as const
          }
        : null
  const quoteAmount =
    tokenAmount && asset ? parsePositiveDisplayUnitAmount(tokenAmount, asset.decimals) : null
  // Reviewed inputs stay stable across live balance, freshness, and price updates.
  const quoteInputKey = JSON.stringify([
    scope,
    open,
    ownedSelection,
    asset?.assetId,
    asset?.fundingSource,
    maxSelected && nativeFeeMaxAsset ? frozenMaxRaw : amount,
    amountUnit,
    maxSelected,
    normalizedRefund,
    creditAccount?.chainFamily,
    creditAccount?.address,
    viewer?.walletAddress,
    viewer?.signingMode,
    accountCatalog?.generationId,
    routePair?.recipient,
    routePair?.origin.assetId,
    routePair?.destination.assetId
  ])
  // USD conversion follows the fast ZEC price feed; that live amount is not a new quote input.
  const quoteKey = quoteInputKey
  const quoteAttemptFailed = failedQuoteInputKey === quoteInputKey
  const amountWithinBalance = Boolean(
    quoteAmount && sourceAvailableRaw && new Big(quoteAmount).lte(sourceAvailableRaw)
  )
  const quotedAmount = quoteState?.key === quoteKey ? quoteState.amount : null
  const quotedAmountWithinBalance = Boolean(
    quotedAmount && sourceAvailableRaw && new Big(quotedAmount).lte(sourceAvailableRaw)
  )
  const shownQuote =
    quoteState?.key === quoteKey &&
    quotedAmountWithinBalance &&
    Date.parse(quoteState.quote.quoteSuccessResult?.quote.deadline ?? '') > Date.now()
      ? quoteState.quote.quoteSuccessResult?.quote
      : null
  const quoteInputsReady = Boolean(
    open &&
    scope &&
    ownedSelection &&
    asset &&
    portfolio.model &&
    chains &&
    depositTarget &&
    routePair &&
    family &&
    normalizedRefund &&
    creditAccount &&
    viewer &&
    quoteAmount &&
    sourceAvailableRaw &&
    amountWithinBalance &&
    (family === 'zcash' || target) &&
    (family === 'evm' || family === 'solana' || family === 'near' || family === 'zcash')
  )
  const quoteEligible = quoteInputsReady && Boolean(routePair) && !shownQuote && !quoteAttemptFailed
  const quoteLoading = Boolean(
    maxEstimating ||
    (!shownQuote &&
      !quoteAttemptFailed &&
      quoteError?.key !== quoteInputKey &&
      ((family === 'zcash' && Boolean(normalizedRefund) && Boolean(quoteAmount) && !zcashViewer) ||
        (needsZecCredit &&
          Boolean(normalizedRefund) &&
          Boolean(quoteAmount) &&
          !zecCreditAddress) ||
        (quoteEligible && (quoteLoadingKey === quoteKey || quoteState?.key !== quoteKey))))
  )
  const source =
    routePair && portfolio.model && receiveTargets?.scope === scope
      ? resolveWalletOwnedQuoteAsset(routePair.origin, portfolio.model, receiveTargets.targets)
      : null
  const sendSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  const zcashSource =
    family === 'zcash' && asset && portfolio.model && catalog.length && sourceAvailableRaw
      ? resolveGasStationZcashDepositSource({
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          fundingSource: asset.fundingSource,
          refundAddress: normalizedRefund,
          viewerAddress: zcashViewer?.walletAddress ?? null,
          availableRaw: sourceAvailableRaw
        })
      : null
  const boundSource: GasStationDepositSource | null =
    zcashSource ??
    (sendSource &&
    sendSource.family !== 'bitcoin' &&
    (sendSource.family === 'evm' || sendSource.family === 'near'
      ? sendSource.refundAddress.toLowerCase() === normalizedRefund
      : sendSource.refundAddress === normalizedRefund)
      ? sendSource
      : null)
  const depositIntent: GasStationDepositIntent = {
    network,
    walletId,
    accountId,
    amount,
    selectedAssetId: selectedAsset?.asset.assetId ?? null,
    selectedFundingSource: selectedAsset?.asset.fundingSource ?? null,
    selectedWalletId: selectedAsset?.walletId ?? null,
    selectedAccountId: selectedAsset?.accountId ?? null
  }
  const depositIntentKey = gasStationDepositIntentKey(depositIntent)
  amountRef.current = amount
  selectedAssetRef.current = selectedAsset
  quoteFetchRef.current =
    asset &&
    portfolio.model &&
    depositTarget &&
    quoteAmount &&
    sourceAvailableRaw &&
    creditAccount &&
    family &&
    normalizedRefund &&
    viewer
      ? {
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          target: depositTarget,
          amount: quoteAmount,
          availableRaw: sourceAvailableRaw,
          refundTo: normalizedRefund,
          creditAccount,
          accountCatalog,
          family,
          fundingSource: asset.fundingSource,
          viewer,
          quoteInputKey
        }
      : null
  const reviewActive = preparedKey === depositIntentKey ? preparedSend : null

  useEffect(() => {
    if (!open || !scope) return
    let cancelled = false
    void swapTokenCatalogClient
      .refresh()
      .then(tokens => {
        if (!cancelled) setCatalog(tokens)
      })
      .catch(() => {
        if (!cancelled) setCatalog([])
      })
    void receiveTargetsClient
      .getAdditionalTargets({ keyDomainId: selectedWalletId!, accountId: selectedAccountId! })
      .then(targets => {
        if (!cancelled) setReceiveTargets({ scope, targets })
      })
      .catch(() => {
        if (!cancelled) setReceiveTargets(null)
      })
    return () => {
      cancelled = true
    }
  }, [open, scope, selectedWalletId, selectedAccountId])

  useEffect(() => {
    if (!open || family !== 'zcash' || !normalizedRefund) {
      setZcashViewer(null)
      return
    }
    const fundingSource = asset?.fundingSource
    if (fundingSource !== 'transparent' && fundingSource !== 'shielded') {
      setZcashViewer(null)
      return
    }
    let cancelled = false
    setZcashViewer(null)
    setQuoteError(null)
    void resolveGasStationZcashQuoteViewer({ fundingSource, refundTo: normalizedRefund })
      .then(viewer => {
        if (!cancelled) setZcashViewer(viewer)
      })
      .catch(() => {
        if (!cancelled) {
          setZcashViewer(null)
          setQuoteError({ key: quoteInputKey, message: 'Deposit quote unavailable' })
        }
      })
    return () => {
      cancelled = true
    }
    // Reload the 1Click owner when the ZEC source changes or the user enters an amount.
  }, [open, family, normalizedRefund, asset?.fundingSource, Boolean(quoteAmount)])

  useEffect(() => {
    if (!open || !needsZecCredit) {
      setZecCreditAddress(null)
      return
    }
    let cancelled = false
    setZecCreditAddress(null)
    void resolveGasStationPrimaryZecCreditAddress()
      .then(address => {
        if (!cancelled) setZecCreditAddress(address)
      })
      .catch(() => {
        if (!cancelled) {
          setZecCreditAddress(null)
          setQuoteError({ key: quoteInputKey, message: 'Deposit quote unavailable' })
        }
      })
    return () => {
      cancelled = true
    }
    // Index-zero ZEC identity is independent of the reviewed amount.
  }, [open, needsZecCredit, accountCatalog?.generationId])

  // Quote requests are keyed by the reviewed inputs, not by changing portfolio/catalog object identity.
  // A failed request stays failed until those inputs change. Zcash sync and confirmed-balance
  // updates must not start another request for the same reviewed amount.
  useEffect(() => {
    if (!quoteEligible) return
    if (quoteRequestRef.current?.key === quoteKey) return
    if (quoteRequestRef.current) {
      window.clearTimeout(quoteRequestRef.current.timer)
      quoteRequestRef.current.controller.abort()
      quoteRequestRef.current = null
    }
    const scheduled = quoteFetchRef.current
    if (!scheduled || scheduled.quoteInputKey !== quoteKey) return
    const controller = new AbortController()
    setQuoteLoadingKey(quoteKey)
    // A previous failure for these inputs must not keep showing while a new quote is in flight.
    setQuoteError(null)
    const timer = window.setTimeout(() => {
      const latest = quoteFetchRef.current
      const request = latest?.quoteInputKey === quoteKey ? latest : scheduled
      void fetchGasStationDepositQuote({
        assetId: request.assetId,
        network: request.network,
        portfolio: request.portfolio,
        catalog: request.catalog,
        target: request.target,
        amount: request.amount,
        availableRaw: request.availableRaw,
        refundTo: request.refundTo,
        creditAccount: request.creditAccount,
        accountCatalog: request.accountCatalog,
        viewer: request.viewer,
        signal: controller.signal
      })
        .then(quote => {
          if (controller.signal.aborted) return
          if (quote.quoteStatus === 'error') {
            setFailedQuoteInputKey(quoteKey)
            setQuoteError({ key: quoteKey, message: quote.message ?? 'Quote unavailable' })
          } else if (
            quote.quoteSuccessResult &&
            !quote.quoteSuccessResult.quote.depositMemo &&
            Date.parse(quote.quoteSuccessResult.quote.deadline) > Date.now()
          ) {
            setQuoteState({ key: quoteKey, amount: request.amount, quote })
            setFailedQuoteInputKey(null)
            setQuoteError(null)
            quoteRequestRef.current = null
          } else {
            setFailedQuoteInputKey(quoteKey)
            setQuoteError({ key: quoteKey, message: 'Deposit quote unavailable' })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setFailedQuoteInputKey(quoteKey)
            setQuoteError({ key: quoteKey, message: 'Deposit quote unavailable' })
          }
        })
        .finally(() => {
          if (!controller.signal.aborted)
            setQuoteLoadingKey(current => (current === quoteKey ? null : current))
        })
    }, 350)
    quoteRequestRef.current = { key: quoteKey, controller, timer }
    // Reviewed inputs are encoded in quoteKey. Live Zcash sync, confirmed balances, ZEC price
    // ticks, and object identity changes must not cancel and restart an in-flight quote.
  }, [quoteEligible, quoteKey])

  useEffect(() => {
    if (open) return
    if (!quoteRequestRef.current) return
    window.clearTimeout(quoteRequestRef.current.timer)
    quoteRequestRef.current.controller.abort()
    quoteRequestRef.current = null
  }, [open])

  useEffect(() => {
    return () => {
      if (!quoteRequestRef.current) return
      window.clearTimeout(quoteRequestRef.current.timer)
      quoteRequestRef.current.controller.abort()
      quoteRequestRef.current = null
    }
  }, [])

  useEffect(() => {
    // Keep the uncertain-submit warning across automatic quote refreshes of the same amount.
    // A different amount is a new deposit try and must clear that warning before the next quote.
    if (keepSendErrorRef.current && sendErrorAmountRef.current === amount) return
    keepSendErrorRef.current = false
    sendErrorAmountRef.current = null
    setSendError(null)
  }, [amount, quoteInputKey])

  useEffect(() => {
    if (!preparedSend || (open && preparedKey === depositIntentKey)) return
    preparedRef.current = null
    setPreparedSend(null)
    setPreparedKey(null)
    if (!busyRef.current) void rejectGasStationDepositSend(preparedSend).catch(() => {})
  }, [open, preparedSend, preparedKey, depositIntentKey])

  async function report(address: string, expectedScope: string) {
    const state = useWalletStore.getState()
    const identity = readGasStationAccountIdentitySync()
    if (
      !validScope ||
      expectedScope !== scope ||
      state.currentNetwork !== network ||
      identity?.walletId !== walletId ||
      identity?.accountId !== accountId
    )
      throw new Error('Wallet changed; return to this account before reporting')
    return gasStationApi.reportDeposit({ deposit_address: address })
  }

  function readDepositIntent(): GasStationDepositIntent {
    const state = useWalletStore.getState()
    const identity = readGasStationAccountIdentitySync()
    const selected = selectedAssetRef.current
    return {
      network: state.currentNetwork,
      walletId: identity?.walletId ?? null,
      accountId: identity?.accountId ?? null,
      amount: amountRef.current,
      selectedAssetId: selected?.asset.assetId ?? null,
      selectedFundingSource: selected?.asset.fundingSource ?? null,
      selectedWalletId: selected?.walletId ?? null,
      selectedAccountId: selected?.accountId ?? null
    }
  }

  async function prepare() {
    if (
      busyRef.current ||
      maxEstimating ||
      !scope ||
      !portfolio.model ||
      !asset ||
      !quoteState ||
      quoteState.key !== quoteKey ||
      !shownQuote ||
      quoteLoading ||
      !boundSource ||
      !routePair ||
      !depositTarget ||
      !quoteState.amount ||
      !family ||
      (family !== 'evm' && family !== 'solana' && family !== 'near' && family !== 'zcash') ||
      !normalizedRefund ||
      !selectedWalletId ||
      network !== 'mainnet'
    )
      return
    busyRef.current = true
    setBusy(true)
    keepSendErrorRef.current = false
    sendErrorAmountRef.current = null
    setSendError(null)
    const startedIntent = readDepositIntent()
    const depositStillCurrent = () =>
      openRef.current && isCurrentGasStationDepositIntent(startedIntent, readDepositIntent())
    try {
      if (family === 'zcash') {
        // Gas Station ZEC identity is the index-0 compressed pubkey, not the refund t-address.
        if (activeAccount?.walletSource.kind === 'software') {
          const address = await resolveGasStationZecBindingAddress()
          if (!depositStillCurrent()) return
          await ensureGasStationDepositRefundBound({
            mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(accountCatalog)?.walletId,
            keyDomainId: selectedWalletId,
            scope,
            family: 'zec',
            address,
            api: gasStationApi,
            isCurrent: depositStillCurrent
          })
        }
      } else {
        await ensureGasStationDepositRefundBound({
          mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(accountCatalog)?.walletId,
          keyDomainId: selectedWalletId,
          scope,
          family,
          address: normalizedRefund,
          api: gasStationApi,
          isCurrent: depositStillCurrent
        })
      }
      if (!depositStillCurrent() || !creditAccount) return
      // Deposits credited to an unbound address stay unattributed, so every payer must check it.
      await ensureGasStationAddressBound({
        scope,
        family: creditAccount.chainFamily,
        address: creditAccount.address,
        primary: true,
        api: gasStationApi,
        isCurrent: depositStillCurrent
      })
      if (!depositStillCurrent()) return
      const send = await prepareGasStationDepositSend({
        context: {
          network,
          walletId: selectedWalletId!,
          accountId: selectedAccountId!,
          portfolio: portfolio.model,
          catalog,
          target: depositTarget,
          boundRefundAddress: boundSource.refundAddress,
          isActive: () => {
            const state = useWalletStore.getState()
            const identity = readGasStationAccountIdentitySync()
            return (
              state.currentNetwork === network &&
              identity?.walletId === selectedWalletId &&
              identity?.accountId === selectedAccountId
            )
          },
          account: activeAccount,
          feeTier
        },
        assetId: asset.assetId,
        amountRaw: quoteState.amount,
        quote: quoteState.quote,
        source: boundSource
      })
      if (!depositStillCurrent() || !send.context.isActive()) {
        await rejectGasStationDepositSend(send)
        return
      }
      preparedRef.current = send
      setPreparedSend(send)
      setPreparedKey(gasStationDepositIntentKey(startedIntent))
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Unable to prepare deposit')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function confirm() {
    const send = preparedRef.current
    if (!send || !reviewActive || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    keepSendErrorRef.current = false
    sendErrorAmountRef.current = null
    setSendError(null)
    try {
      const submission = await approveGasStationDepositSend(send, quoteDepositTransferClient, {
        sendTransaction
      })
      if (
        submission.family === 'zcash' &&
        'step' in submission.value &&
        submission.value.step === 'failed'
      ) {
        preparedRef.current = null
        setPreparedSend(null)
        setPreparedKey(null)
        keepSendErrorRef.current = true
        sendErrorAmountRef.current = amount
        setSendError(submission.value.error || t('gasStation.prepareDepositFailed'))
        return
      }
      if (!isBroadcastGasStationDeposit(submission)) {
        preparedRef.current = null
        setPreparedSend(null)
        setPreparedKey(null)
        keepSendErrorRef.current = true
        sendErrorAmountRef.current = amount
        setSendError(t('gasStation.awaitingBroadcast'))
        return
      }
      const pending = {
        address: send.quote.depositAddress,
        scope: JSON.stringify([network, send.context.walletId, send.context.accountId])
      }
      setPendingReport(pending)
      keepSendErrorRef.current = false
      sendErrorAmountRef.current = null
      setSendError(null)
      toast.success(t('gasStation.depositSubmitted'), t('gasStation.depositAwaiting'))
      onOpenChange(false)
      preparedRef.current = null
      setPreparedSend(null)
      setPreparedKey(null)
      try {
        onUpdate?.()
      } catch {}
      try {
        await report(pending.address, pending.scope)
      } catch (error) {
        console.error(error)
      }
      setPendingReport(null)
    } catch (error) {
      preparedRef.current = null
      setPreparedSend(null)
      setPreparedKey(null)
      keepSendErrorRef.current = true
      sendErrorAmountRef.current = amount
      setSendError(
        `Submission outcome is uncertain. Check activity before sending again. ${error instanceof Error ? error.message : ''}`
      )
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!open) {
      setAmount('')
      setAmountUnit('usd')
      setSelectedAmount(null)
      setMaxSelected(false)
      setFrozenMaxRaw(null)
      setMaxEstimating(false)
      maxEstimateRef.current += 1
      setPickerOpen(false)
      setSelectedAsset(null)
      keepSendErrorRef.current = false
      sendErrorAmountRef.current = null
      setSendError(null)
      setQuoteError(null)
      setFailedQuoteInputKey(null)
      setQuoteState(null)
      setZcashViewer(null)
    }
  }, [open])

  function changeAmount(value: string) {
    setAmount(value)
    setSelectedAmount(null)
    setMaxSelected(false)
    setFrozenMaxRaw(null)
    maxEstimateRef.current += 1
  }

  function toggleAmountUnit() {
    if (!asset) return
    if (!amount) {
      setAmountUnit(current => (current === 'usd' ? 'token' : 'usd'))
      return
    }
    if (amountUnit === 'usd') {
      if (tokenAmount === null) return
      setAmount(tokenAmount)
      setAmountUnit('token')
    } else {
      if (usdAmount === null) return
      setAmount(usdAmount)
      setAmountUnit('usd')
    }
    setSelectedAmount(null)
    setMaxSelected(false)
    setFrozenMaxRaw(null)
    maxEstimateRef.current += 1
  }

  function fillMaximum(maximum: string, maximumRaw: string | null) {
    if (amountUnit === 'usd') {
      const nextAmount = tokenToUsd(maximum, price)
      if (nextAmount === null) return
      setAmount(nextAmount)
    } else {
      setAmount(maximum)
    }
    setSelectedAmount(null)
    setFrozenMaxRaw(maximumRaw)
    setMaxSelected(true)
  }

  async function selectMax() {
    if (!asset || maxEstimating) return
    const generation = ++maxEstimateRef.current
    if (zcashMaxAsset) {
      let availableRaw: string | null = null
      try {
        availableRaw = parseDisplayUnitAmount(asset.available, asset.decimals)
      } catch {
        availableRaw = null
      }
      const maximumRaw = availableRaw
        ? provisionalGasStationZcashDepositMaximumRaw(availableRaw, feeTier)
        : null
      if (!maximumRaw) {
        setSendError('Insufficient ZEC balance for the deposit amount and network fee')
        return
      }
      fillMaximum(formatBaseUnitDecimalAmount(maximumRaw, asset.decimals), maximumRaw)
      return
    }
    if (!nativeFeeMaxAsset) {
      fillMaximum(asset.available, null)
      return
    }
    if (!boundSource || boundSource.family === 'zcash') {
      setSendError('Unable to prepare deposit')
      return
    }
    setMaxEstimating(true)
    setSendError(null)
    try {
      const maximumRaw = await estimateGasStationNativeDepositMaximum(boundSource, { feeTier })
      if (generation !== maxEstimateRef.current || !openRef.current) return
      fillMaximum(formatBaseUnitDecimalAmount(maximumRaw, asset.decimals), maximumRaw)
    } catch (error) {
      if (generation !== maxEstimateRef.current || !openRef.current) return
      setSendError(
        error instanceof Error
          ? error.message
          : 'Insufficient balance for the deposit amount and network fee'
      )
    } finally {
      if (generation === maxEstimateRef.current) setMaxEstimating(false)
    }
  }

  function selectPreset(value: string) {
    setAmountUnit('usd')
    setSelectedAmount(value)
    setAmount(Number(value).toFixed(2))
    setMaxSelected(false)
    setFrozenMaxRaw(null)
    maxEstimateRef.current += 1
  }

  function presetTokenAmount(value: string) {
    return asset ? usdToToken(value, price, asset.decimals) : null
  }

  function selectAsset(item: { asset: DepositAsset; walletId: string; accountId: string }) {
    setSelectedAsset({
      asset: item.asset,
      walletId: item.walletId,
      accountId: item.accountId,
      context: `${network}:${walletId}:${accountId}`
    })
    setSelectedAmount(null)
    setMaxSelected(false)
    setFrozenMaxRaw(null)
    maxEstimateRef.current += 1
    if (amountUnit === 'token' && amount && !isAmountDraft(amount, item.asset.decimals)) {
      setAmount('')
    }
  }

  function cancelReview() {
    if (!reviewActive) return
    preparedRef.current = null
    setPreparedSend(null)
    setPreparedKey(null)
    void rejectGasStationDepositSend(reviewActive).catch(() => {})
  }

  return {
    amount,
    amountDecimals,
    invalidAmount: amountDraft === null,
    amountUnit,
    selectedAmount,
    pickerOpen,
    setPickerOpen,
    asset,
    selectedAsset,
    tokenAmount,
    usdAmount,
    price,
    quoteLoading,
    shownQuote,
    quoteError,
    quoteKey: quoteInputKey,
    ownedSelection,
    boundSource,
    network,
    busy,
    maxEstimating,
    maxDisabled:
      !asset ||
      maxEstimating ||
      (nativeFeeMaxAsset && !zcashMaxAsset && (!boundSource || boundSource.family === 'zcash')),
    pendingReport,
    reviewActive,
    sendError,
    canClose: !busyRef.current,
    changeAmount,
    toggleAmountUnit,
    selectMax,
    selectPreset,
    presetTokenAmount,
    selectAsset,
    prepare,
    confirm,
    cancelReview
  }
}
