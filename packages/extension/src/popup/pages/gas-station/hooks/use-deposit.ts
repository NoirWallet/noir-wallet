import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { getZcashChainId } from '@/core/chains/registry'
import {
  formatBaseUnitDecimalAmount,
  isAmountDraft,
  parseDisplayUnitAmount,
  parsePositiveDisplayUnitAmount
} from '@/lib/number-format'
import type {
  QuoteParams,
  QuoteResult
} from '@/services/clients/near-intents/one-click/intents-api'
import { receiveTargetsClient } from '@/services/account/receive-targets-client'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import {
  resolveGasStationPrimaryZecCreditAddress,
  resolveGasStationZcashQuoteViewer
} from '@/services/gas-station/ensure-binding'
import {
  estimateGasStationNativeDepositMaximum,
  gasStationDepositPaysFeeFromNativeAsset,
  provisionalGasStationZcashDepositMaximumRaw
} from '@/services/gas-station/deposit-maximum'
import { useChains } from './use-chains'
import { findAssetPrice } from '@/core/prices'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useTransaction } from '@/popup/hooks/useTransaction'
import { interactWithZcashQuoteSigner } from '@/popup/lib/wallet-signing'
import { toast } from '@/store/toast-store'
import { readGasStationAccountContext } from '@/services/gas-station/account-scope'
import { useSettingsStore } from '@/store/settings-store'
import { useGasStationAccountScope } from './use-gas-station-account-scope'
import {
  gasStationBalanceScope,
  selectGasStationDepositTarget,
  useGasStationChainStore
} from '@/store/gas-station-store'
import {
  rejectGasStationDepositSend,
  type PreparedDepositSend
} from '@/services/gas-station/deposit-client'
import {
  prepareGasStationDeposit,
  resolveGasStationDepositSource,
  submitGasStationDeposit
} from '@/services/gas-station/deposit-submission'
import {
  DEPOSIT_USD_DECIMALS,
  listDepositAssets,
  resolveDepositTokenAmount,
  tokenToUsd,
  usdToToken,
  type DepositAsset
} from '@/services/gas-station/deposit-assets'
import {
  gasStationDepositIntentKey,
  isCurrentGasStationDepositIntent,
  type GasStationDepositIntent
} from '@/core/gas-station/deposit-intent'
import {
  fetchGasStationDepositQuote,
  resolveGasStationDepositAccounts,
  gasStationPrimaryNeedsZecDepositCredit,
  resolveGasStationDepositGasCredit,
  resolveGasStationDepositPair,
  resolveGasStationDepositZcashRefund,
  resolveGasStationZcashDepositSource,
  selectDefaultGasStationDepositAsset,
  validateGasStationDepositQuoteTerms
} from '@/services/gas-station/deposit-quote'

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
  const maxEstimateRef = useRef(0)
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
  const [prepared, setPrepared] = useState<{ send: PreparedDepositSend; key: string } | null>(null)
  const preparedRef = useRef<PreparedDepositSend | null>(null)
  const quoteRequestRef = useRef<{
    key: string
    controller: AbortController
    timer: number
  } | null>(null)
  const quoteFetchRef = useRef<{
    key: string
    request: Omit<Parameters<typeof fetchGasStationDepositQuote>[0], 'signal'>
  } | null>(null)
  const busyRef = useRef(false)
  const openRef = useRef(open)
  openRef.current = open
  const amountRef = useRef('')
  const selectedAssetRef = useRef<typeof selectedAsset>(null)
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  // Post-submit warnings must survive a later quote refresh of the same amount.
  const sendErrorAmountRef = useRef<string | null>(null)
  const [pendingReport, setPendingReport] = useState(false)
  const [catalog, setCatalog] = useState<
    readonly import('@/core/chains/swap-token-catalog').SwapToken[]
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
  const [zcashViewer, setZcashViewer] = useState<{
    key: string
    viewer: NonNullable<QuoteParams['viewer']>
  } | null>(null)
  const [viewerErrorKey, setViewerErrorKey] = useState<string | null>(null)
  const [zecCredit, setZecCredit] = useState<{ key: string; address: string | null } | null>(null)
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
    : selectDefaultGasStationDepositAsset(assets, network, portfolio.model, catalog)
  const price = asset ? (findAssetPrice(prices, asset.assetId)?.priceUsd ?? null) : null
  const amountDecimals = amountUnit === 'usd' ? DEPOSIT_USD_DECIMALS : (asset?.decimals ?? 18)
  const amountDraft = isAmountDraft(amount, amountDecimals) ? amount : null
  const nativeFeeMaxAsset = Boolean(asset && gasStationDepositPaysFeeFromNativeAsset(asset))
  const isZcash = asset?.chainId === getZcashChainId(network)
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
  const targets = receiveTargets?.scope === scope ? receiveTargets.targets : null
  const accounts = isZcash
    ? null
    : resolveGasStationDepositAccounts(asset?.chainId, targets, accountCatalog)
  const zcashRefund = isZcash
    ? resolveGasStationDepositZcashRefund(activeAccount, network, asset?.fundingSource)
    : null
  const refundTo = zcashRefund ?? accounts?.refundTo
  const catalogCredit = isZcash
    ? resolveGasStationDepositGasCredit(accountCatalog, 'zcash', asset?.chainId ?? '')
    : accounts?.creditAccount
  const zecCreditKey =
    scope && refundTo && !catalogCredit && gasStationPrimaryNeedsZecDepositCredit(accountCatalog)
      ? JSON.stringify([scope, accountCatalog?.generationId])
      : null
  const currentZecCredit = zecCredit?.key === zecCreditKey ? zecCredit : null
  const creditAccount =
    catalogCredit ??
    (currentZecCredit?.address
      ? { chainFamily: 'zec' as const, address: currentZecCredit.address }
      : null)
  const viewerKey =
    scope && zcashRefund ? JSON.stringify([scope, zcashRefund, asset?.fundingSource]) : null
  const viewer = isZcash
    ? zcashViewer && zcashViewer.key === viewerKey
      ? zcashViewer.viewer
      : null
    : accounts?.viewer
  const quoteAmount =
    tokenAmount && asset ? parsePositiveDisplayUnitAmount(tokenAmount, asset.decimals) : null
  // Reviewed inputs stay stable across live balance, freshness, and price updates.
  const quoteKey = JSON.stringify([
    scope,
    open,
    ownedSelection,
    asset?.assetId,
    asset?.fundingSource,
    maxSelected && nativeFeeMaxAsset ? frozenMaxRaw : amount,
    maxSelected,
    amountUnit,
    refundTo,
    creditAccount?.chainFamily,
    creditAccount?.address,
    viewer?.walletAddress,
    viewer?.signingMode,
    accountCatalog?.generationId,
    routePair?.recipient,
    routePair?.origin.assetId,
    routePair?.destination.assetId
  ])
  const viewerError =
    (viewerKey && viewerErrorKey === viewerKey && !viewer) || currentZecCredit?.address === null
      ? { key: quoteKey, message: 'Deposit quote unavailable' }
      : null
  const quoteAttemptFailed = failedQuoteInputKey === quoteKey
  const quotedAmount = quoteState?.key === quoteKey ? quoteState.amount : null
  const shownQuote =
    quoteState?.key === quoteKey &&
    quotedAmount &&
    sourceAvailableRaw &&
    BigInt(quotedAmount) <= BigInt(sourceAvailableRaw) &&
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
    refundTo &&
    creditAccount &&
    quoteAmount &&
    sourceAvailableRaw &&
    BigInt(quoteAmount) <= BigInt(sourceAvailableRaw)
  )
  const assetFresh =
    portfolio.model?.assets.find(item => item.asset.id === asset?.assetId)?.freshness === 'fresh'
  const quoteEligible =
    quoteInputsReady &&
    Boolean(viewer) &&
    (isZcash || assetFresh) &&
    !shownQuote &&
    !quoteAttemptFailed
  const quoteLoading =
    maxEstimating ||
    Boolean(
      !shownQuote &&
      !quoteAttemptFailed &&
      !viewerError &&
      quoteError?.key !== quoteKey &&
      ((zecCreditKey && !currentZecCredit && quoteAmount) ||
        (quoteInputsReady && (isZcash ? !viewer : !assetFresh)) ||
        (quoteEligible && (quoteLoadingKey === quoteKey || quoteState?.key !== quoteKey)))
    )
  const zcashSource =
    isZcash && asset && portfolio.model && routePair && refundTo && sourceAvailableRaw
      ? resolveGasStationZcashDepositSource({
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          fundingSource: asset.fundingSource,
          refundAddress: refundTo,
          viewerAddress: viewer?.walletAddress ?? null,
          availableRaw: sourceAvailableRaw
        })
      : null
  const boundSource = isZcash
    ? zcashSource
    : routePair && portfolio.model && accounts && assetFresh
      ? resolveGasStationDepositSource(
          routePair.origin,
          portfolio.model,
          targets,
          accounts.refundTo
        )
      : null
  const depositIntent: GasStationDepositIntent = {
    network,
    walletId,
    accountId,
    amount: `${amountUnit}:${amount}`,
    selectedAssetId: selectedAsset?.asset.assetId ?? null,
    selectedFundingSource: selectedAsset?.asset.fundingSource ?? null,
    selectedWalletId: selectedAsset?.walletId ?? null,
    selectedAccountId: selectedAsset?.accountId ?? null
  }
  const depositIntentKey = gasStationDepositIntentKey(depositIntent)
  amountRef.current = depositIntent.amount
  selectedAssetRef.current = selectedAsset
  const reviewKey = JSON.stringify([depositIntentKey, quoteKey, feeTier])
  const reviewKeyRef = useRef(reviewKey)
  reviewKeyRef.current = reviewKey
  const reviewActive = prepared?.key === reviewKey ? prepared.send : null
  const maxSource = boundSource && boundSource.family !== 'zcash' ? boundSource : null
  const maxDisabled =
    !asset || busy || maxEstimating || (nativeFeeMaxAsset && !isZcash && !maxSource)
  const maxKey = JSON.stringify([reviewKey, maxSource?.refundAddress, sourceAvailableRaw])
  useEffect(() => {
    setMaxEstimating(false)
    return () => {
      maxEstimateRef.current += 1
    }
  }, [maxKey])
  quoteFetchRef.current =
    quoteEligible &&
    asset &&
    portfolio.model &&
    depositTarget &&
    quoteAmount &&
    sourceAvailableRaw &&
    creditAccount &&
    refundTo &&
    viewer
      ? {
          key: quoteKey,
          request: {
            assetId: asset.assetId,
            network,
            portfolio: portfolio.model,
            catalog,
            target: depositTarget,
            amount: quoteAmount,
            availableRaw: sourceAvailableRaw,
            refundTo,
            creditAccount,
            accountCatalog,
            viewer
          }
        }
      : null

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

  const fundingSource = asset?.fundingSource
  const hasQuoteAmount = Boolean(quoteAmount)
  useEffect(() => {
    if (!open || !viewerKey || !zcashRefund || !hasQuoteAmount) {
      setZcashViewer(null)
      setViewerErrorKey(null)
      return
    }
    if (fundingSource !== 'transparent' && fundingSource !== 'shielded') {
      setZcashViewer(null)
      return
    }
    let cancelled = false
    setViewerErrorKey(null)
    void resolveGasStationZcashQuoteViewer({ fundingSource, refundTo: zcashRefund })
      .then(viewer => {
        if (!cancelled) setZcashViewer({ key: viewerKey, viewer })
      })
      .catch(() => {
        if (!cancelled) {
          setZcashViewer(null)
          setViewerErrorKey(viewerKey)
        }
      })
    return () => {
      cancelled = true
    }
  }, [open, viewerKey, zcashRefund, fundingSource, hasQuoteAmount])

  useEffect(() => {
    return () => {
      const request = quoteRequestRef.current
      if (request?.key !== quoteKey) return
      window.clearTimeout(request.timer)
      request.controller.abort()
      quoteRequestRef.current = null
    }
  }, [quoteKey])

  useEffect(() => {
    if (!open || !zecCreditKey) {
      setZecCredit(null)
      return
    }
    let cancelled = false
    void resolveGasStationPrimaryZecCreditAddress()
      .then(address => {
        if (!cancelled) setZecCredit({ key: zecCreditKey, address })
      })
      .catch(() => {
        if (!cancelled) setZecCredit({ key: zecCreditKey, address: null })
      })
    return () => {
      cancelled = true
    }
    // Index-zero ZEC identity is independent of the reviewed amount.
  }, [open, zecCreditKey])

  // Quote requests are keyed by the reviewed inputs, not by changing portfolio/catalog object identity.
  // A failed request stays failed until those inputs change. Zcash sync and confirmed-balance
  // updates must not start another request for the same reviewed amount.
  useEffect(() => {
    if (!quoteEligible) return
    if (quoteRequestRef.current?.key === quoteKey) return
    const scheduled = quoteFetchRef.current
    if (!scheduled || scheduled.key !== quoteKey) return
    const controller = new AbortController()
    setQuoteLoadingKey(quoteKey)
    // A previous failure for these inputs must not keep showing while a new quote is in flight.
    setQuoteError(null)
    const timer = window.setTimeout(() => {
      const latest = quoteFetchRef.current
      if (latest?.key !== quoteKey) {
        quoteRequestRef.current = null
        setQuoteLoadingKey(current => (current === quoteKey ? null : current))
        return
      }
      const { request } = latest
      void fetchGasStationDepositQuote({
        ...request,
        signal: controller.signal
      })
        .then(quote => {
          if (controller.signal.aborted) return
          if (quote.quoteStatus === 'error') {
            setFailedQuoteInputKey(quoteKey)
            setQuoteError({ key: quoteKey, message: quote.message ?? 'Quote unavailable' })
          } else if (validateGasStationDepositQuoteTerms(quote, request.amount)) {
            setQuoteState({ key: quoteKey, amount: request.amount, quote })
            setFailedQuoteInputKey(null)
            setQuoteError(null)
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
          if (!controller.signal.aborted) {
            quoteRequestRef.current = null
            setQuoteLoadingKey(current => (current === quoteKey ? null : current))
          }
        })
    }, 350)
    quoteRequestRef.current = { key: quoteKey, controller, timer }
    // Reviewed inputs are encoded in quoteKey. Live Zcash sync, confirmed balances, ZEC price
    // ticks, and object identity changes must not cancel and restart an in-flight quote.
  }, [quoteEligible, quoteKey])

  useEffect(() => {
    // Keep the uncertain-submit warning across automatic quote refreshes of the same amount.
    // A different amount is a new deposit try and must clear that warning before the next quote.
    if (sendErrorAmountRef.current === amount) return
    sendErrorAmountRef.current = null
    setSendError(null)
  }, [amount, quoteKey])

  useEffect(() => {
    if (!prepared || (open && prepared.key === reviewKey)) return
    clearPrepared()
    if (!busyRef.current) void rejectGasStationDepositSend(prepared.send).catch(() => {})
  }, [open, prepared, reviewKey])

  function clearPrepared() {
    preparedRef.current = null
    setPrepared(null)
  }

  function readDepositIntent(): GasStationDepositIntent {
    const selected = selectedAssetRef.current
    return {
      ...readGasStationAccountContext(),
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
      !creditAccount ||
      !selectedWalletId ||
      !selectedAccountId
    )
      return
    busyRef.current = true
    setBusy(true)
    sendErrorAmountRef.current = null
    setSendError(null)
    const startedIntent = readDepositIntent()
    const depositStillCurrent = () =>
      openRef.current &&
      reviewKeyRef.current === reviewKey &&
      isCurrentGasStationDepositIntent(startedIntent, readDepositIntent())
    try {
      const send = await prepareGasStationDeposit({
        context: {
          network,
          walletId: selectedWalletId,
          accountId: selectedAccountId,
          portfolio: portfolio.model,
          catalog,
          target: depositTarget,
          account: activeAccount,
          feeTier
        },
        assetId: asset.assetId,
        amountRaw: quoteState.amount,
        quote: quoteState.quote,
        source: boundSource,
        accountCatalog,
        creditAccount,
        isCurrent: depositStillCurrent
      })
      if (!send) return
      if (!depositStillCurrent() || !send.context.isActive()) {
        await rejectGasStationDepositSend(send)
        return
      }
      preparedRef.current = send
      setPrepared({ send, key: reviewKey })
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
    sendErrorAmountRef.current = null
    setSendError(null)
    try {
      const warning = await submitGasStationDeposit(
        send,
        scope,
        () => {
          setPendingReport(true)
          sendErrorAmountRef.current = null
          setSendError(null)
          toast.success(t('gasStation.depositSubmitted'), t('gasStation.depositAwaiting'))
          onOpenChange(false)
          clearPrepared()
          try {
            onUpdate?.()
          } catch {}
        },
        { sendTransaction, interact: interactWithZcashQuoteSigner }
      )
      if (warning) {
        clearPrepared()
        sendErrorAmountRef.current = amount
        setSendError(warning)
      } else {
        setPendingReport(false)
      }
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
      resetMaximum()
      setPickerOpen(false)
      setSelectedAsset(null)
      sendErrorAmountRef.current = null
      setSendError(null)
      setQuoteError(null)
      setFailedQuoteInputKey(null)
      setQuoteState(null)
      setZcashViewer(null)
    }
  }, [open])

  function resetMaximum() {
    maxEstimateRef.current += 1
    setMaxEstimating(false)
    setMaxSelected(false)
    setFrozenMaxRaw(null)
  }

  function changeAmount(value: string) {
    setAmount(value)
    setSelectedAmount(null)
    resetMaximum()
  }

  function toggleAmountUnit() {
    if (!asset) return
    if (!amount) {
      resetMaximum()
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
    resetMaximum()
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
    if (!asset || maxDisabled || busyRef.current) return
    if (!nativeFeeMaxAsset) return fillMaximum(asset.available, null)
    if (isZcash) {
      const maximumRaw = sourceAvailableRaw
        ? provisionalGasStationZcashDepositMaximumRaw(sourceAvailableRaw, feeTier)
        : null
      if (!maximumRaw) {
        setSendError('Insufficient ZEC balance for the deposit amount and network fee')
        return
      }
      return fillMaximum(formatBaseUnitDecimalAmount(maximumRaw, asset.decimals), maximumRaw)
    }
    if (!maxSource) return
    const generation = ++maxEstimateRef.current
    const current = () =>
      generation === maxEstimateRef.current && openRef.current && reviewKeyRef.current === reviewKey
    setMaxEstimating(true)
    setSendError(null)
    try {
      const maximumRaw = await estimateGasStationNativeDepositMaximum(maxSource, { feeTier })
      if (current())
        fillMaximum(formatBaseUnitDecimalAmount(maximumRaw, asset.decimals), maximumRaw)
    } catch (error) {
      if (current())
        setSendError(error instanceof Error ? error.message : 'Unable to prepare deposit')
    } finally {
      if (generation === maxEstimateRef.current) setMaxEstimating(false)
    }
  }

  function selectPreset(value: string) {
    setAmountUnit('usd')
    setSelectedAmount(value)
    setAmount(Number(value).toFixed(2))
    resetMaximum()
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
    resetMaximum()
    if (amountUnit === 'token' && amount && !isAmountDraft(amount, item.asset.decimals)) {
      setAmount('')
    }
  }

  function cancelReview() {
    if (!reviewActive) return
    clearPrepared()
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
    quoteError: viewerError ?? quoteError,
    quoteKey,
    ownedSelection,
    boundSource,
    network,
    busy,
    pendingReport,
    reviewActive,
    sendError,
    canClose: !busyRef.current,
    changeAmount,
    toggleAmountUnit,
    selectMax,
    maxDisabled,
    maxEstimating,
    selectPreset,
    presetTokenAmount,
    selectAsset,
    prepare,
    confirm,
    cancelReview
  }
}
