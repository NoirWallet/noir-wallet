import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import Big from '@/lib/big'
import { getZcashChainId } from '@/core/chains/registry'
import type { QuoteResult } from '@/services/swap/intents/intents-api'
import { receiveTargetsClient } from '@/services/account/receive-targets-client'
import { swapTokenCatalogClient } from '@/services/swap/swap-token-catalog-client'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { ensureGasStationDepositRefundBound } from '@/services/gas-station/ensure-binding'
import { useChains } from './use-chains'
import { findAssetPrice } from '@/core/prices'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { toast } from '@/store/toast-store'
import { useWalletStore } from '@/store/wallet-store'
import { readGasStationAccountIdentitySync } from '@/services/gas-station/account-scope'
import { useGasStationAccountScope } from './use-gas-station-account-scope'
import {
  gasStationBalanceScope,
  selectGasStationDepositTarget,
  useGasStationChainStore
} from '@/store/gas-station-store'
import {
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution
} from '@/services/swap/quote-deposit-transfer-client'
import {
  approveGasStationDepositSend,
  prepareGasStationDepositSend,
  rejectGasStationDepositSend,
  type PreparedDepositSend
} from '@/services/gas-station/deposit-client'
import {
  isDepositTokenAmountInput,
  isDepositUsdAmountInput,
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
} from '../deposit-modal/intent'
import {
  fetchGasStationDepositQuote,
  resolveGasStationDepositCreditAccount,
  resolveGasStationDepositOrigin,
  resolveGasStationDepositPair
} from '@/services/gas-station/deposit-quote'

interface UseDepositOptions {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}

export function useDeposit({ open, onOpenChange, onUpdate }: UseDepositOptions) {
  const { t } = useTranslation()
  const [amount, setAmount] = useState('')
  const [amountUnit, setAmountUnit] = useState<'usd' | 'token'>('usd')
  const [selectedAmount, setSelectedAmount] = useState<string | null>(null)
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
  const busyRef = useRef(false)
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
    readonly import('@/core/chains/swap-token-catalog').SwapToken[]
  >([])
  const [receiveTargets, setReceiveTargets] = useState<{
    scope: string
    targets: Awaited<ReturnType<typeof receiveTargetsClient.getAdditionalTargets>>
  } | null>(null)
  const [quoteState, setQuoteState] = useState<{ key: string; quote: QuoteResult } | null>(null)
  const [quoteLoadingKey, setQuoteLoadingKey] = useState<string | null>(null)
  const [quoteError, setQuoteError] = useState<{ key: string; message: string } | null>(null)
  const assets = listDepositAssets(validScope ? portfolio.model : null, {
    network,
    zcash,
    source: selectedAsset?.asset.fundingSource
  })
  const asset = selectedAsset
    ? validScope && selectedInContext
      ? (assets.find(item => item.assetId === selectedAsset.asset.assetId) ?? null)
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
  const tokenAmount = asset
    ? amountUnit === 'token'
      ? resolveDepositTokenAmount(amount, asset.decimals)
      : usdToToken(amount || '0', price, asset.decimals)
    : null
  const usdAmount =
    amountUnit === 'usd' ? amount : tokenAmount === null ? null : tokenToUsd(tokenAmount, price)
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
  const pair = pairInput ? resolveGasStationDepositPair(pairInput) : null
  // Route matching can ignore freshness so a stale balance still counts as quote-ready.
  const routePair = pairInput
    ? resolveGasStationDepositPair({ ...pairInput, requireFresh: false })
    : null
  const assetFresh =
    portfolio.model?.assets.find(item => item.asset.id === asset?.assetId)?.freshness === 'fresh'
  const target =
    receiveTargets?.scope === scope
      ? receiveTargets.targets?.targets.find(item => item.chain.id === asset?.chainId)
      : null
  const family = target?.chain.family
  const refundTo = target && target.kind === family ? target.address : ''
  const normalizedRefund = family === 'evm' || family === 'near' ? refundTo.toLowerCase() : refundTo
  const creditAccount =
    family === 'evm' || family === 'solana' || family === 'near'
      ? resolveGasStationDepositCreditAccount(accountCatalog, family, asset?.chainId ?? '')
      : null
  const quoteAmount =
    tokenAmount && asset && new Big(tokenAmount).gt(0)
      ? new Big(tokenAmount)
          .times(new Big(10).pow(asset.decimals))
          .round(0, Big.roundDown)
          .toFixed(0)
      : null
  const quoteKey = JSON.stringify([
    scope,
    open,
    ownedSelection,
    asset?.assetId,
    amount,
    quoteAmount,
    normalizedRefund,
    creditAccount?.chainFamily,
    creditAccount?.address,
    accountCatalog?.generationId,
    pair?.recipient,
    pair?.origin.assetId,
    pair?.destination.assetId,
    portfolio.model?.assets.find(item => item.asset.id === asset?.assetId)?.balance.availableRaw
  ])
  const shownQuote =
    quoteState?.key === quoteKey &&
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
    quoteAmount &&
    quoteAmount !== '0' &&
    target &&
    (family === 'evm' || family === 'solana' || family === 'near')
  )
  // Stale balances are not quoted; wait for a fresh snapshot instead of skipping the request.
  const waitingForFreshQuote = quoteInputsReady && !assetFresh
  const quoteEligible = quoteInputsReady && Boolean(pair) && assetFresh
  const quoteLoading = Boolean(
    !shownQuote &&
    quoteError?.key !== quoteKey &&
    (waitingForFreshQuote ||
      (quoteEligible && (quoteLoadingKey === quoteKey || quoteState?.key !== quoteKey)))
  )
  const source =
    pair && portfolio.model && receiveTargets?.scope === scope
      ? resolveWalletOwnedQuoteAsset(pair.origin, portfolio.model, receiveTargets.targets)
      : null
  const sendSource = source
    ? selectWalletOwnedQuoteAssetExecution(source, 'main', undefined, true)
    : null
  const boundSource =
    sendSource &&
    sendSource.family !== 'bitcoin' &&
    (sendSource.family === 'evm' || sendSource.family === 'near'
      ? sendSource.refundAddress.toLowerCase() === normalizedRefund
      : sendSource.refundAddress === normalizedRefund)
      ? sendSource
      : null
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
    if (!waitingForFreshQuote) return
    let cancelled = false
    // Refresh the selected chain even if the wallet page is not considered active.
    void portfolio.refresh(true, { chainIds: [asset!.chainId] }).then(async ok => {
      if (cancelled) return
      const latest = await portfolio.readLatest()
      if (cancelled) return
      const freshness = latest?.assets.find(item => item.asset.id === asset?.assetId)?.freshness
      if (!ok || freshness !== 'fresh') {
        setQuoteError({ key: quoteKey, message: 'Deposit quote unavailable' })
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    waitingForFreshQuote,
    portfolio.refresh,
    portfolio.readLatest,
    asset?.assetId,
    asset?.chainId,
    quoteKey
  ])

  // Quote requests are keyed by the reviewed inputs, not by changing portfolio/catalog object identity.
  // A failed request is not automatically retried on every render; changing inputs permits a fresh quote.
  useEffect(() => {
    if (!quoteEligible) return
    const controller = new AbortController()
    setQuoteLoadingKey(quoteKey)
    // A previous failure for this quoteKey must not keep showing while a new quote is in flight.
    setQuoteError(null)
    const timer = window.setTimeout(() => {
      void fetchGasStationDepositQuote({
        assetId: asset!.assetId,
        network,
        portfolio: portfolio.model!,
        catalog,
        target: depositTarget,
        amount: quoteAmount!,
        refundTo: normalizedRefund,
        creditAccount: creditAccount!,
        accountCatalog,
        viewer: {
          chainFamily: family as 'evm' | 'solana' | 'near',
          walletAddress: normalizedRefund,
          signingMode: 'public'
        },
        signal: controller.signal
      })
        .then(quote => {
          if (controller.signal.aborted) return
          if (quote.quoteStatus === 'error') {
            setQuoteError({ key: quoteKey, message: quote.message ?? 'Quote unavailable' })
          } else if (
            quote.quoteSuccessResult &&
            !quote.quoteSuccessResult.quote.depositMemo &&
            Date.parse(quote.quoteSuccessResult.quote.deadline) > Date.now()
          ) {
            setQuoteState({ key: quoteKey, quote })
            setQuoteError(null)
          } else {
            setQuoteError({ key: quoteKey, message: 'Deposit quote unavailable' })
          }
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setQuoteError({ key: quoteKey, message: 'Deposit quote unavailable' })
        })
        .finally(() => {
          if (!controller.signal.aborted)
            setQuoteLoadingKey(current => (current === quoteKey ? null : current))
        })
    }, 350)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
    // Quote inputs, including the balance, are encoded in quoteKey. Object identity changes alone
    // must not cancel and restart an in-flight quote.
  }, [quoteEligible, quoteKey])

  useEffect(() => {
    // Keep the uncertain-submit warning across automatic quote refreshes of the same amount.
    // A different amount is a new deposit try and must clear that warning before the next quote.
    if (keepSendErrorRef.current && sendErrorAmountRef.current === amount) return
    keepSendErrorRef.current = false
    sendErrorAmountRef.current = null
    setSendError(null)
  }, [amount, quoteKey])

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
      !scope ||
      !portfolio.model ||
      !asset ||
      !quoteState ||
      quoteState.key !== quoteKey ||
      !shownQuote ||
      quoteLoading ||
      !boundSource ||
      !pair ||
      !depositTarget ||
      !quoteAmount ||
      !family ||
      (family !== 'evm' && family !== 'solana' && family !== 'near') ||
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
      await ensureGasStationDepositRefundBound({
        mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(accountCatalog)?.walletId,
        keyDomainId: selectedWalletId,
        scope,
        family,
        address: normalizedRefund,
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
          }
        },
        assetId: asset.assetId,
        amountRaw: quoteAmount,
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
      const submission = await approveGasStationDepositSend(send)
      if (submission.value.status !== 'broadcast') {
        preparedRef.current = null
        setPreparedSend(null)
        setPreparedKey(null)
        keepSendErrorRef.current = true
        sendErrorAmountRef.current = amount
        setSendError(
          'Transfer is awaiting signing or broadcast. Check your activity before retrying; do not send again.'
        )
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
      setPickerOpen(false)
      setSelectedAsset(null)
      keepSendErrorRef.current = false
      sendErrorAmountRef.current = null
      setSendError(null)
    }
  }, [open])

  function changeAmount(value: string) {
    const normalized = value.startsWith('.') ? `0${value}` : value
    const valid =
      amountUnit === 'usd'
        ? isDepositUsdAmountInput(normalized)
        : isDepositTokenAmountInput(normalized, asset?.decimals ?? 18)
    if (!valid) return
    setAmount(normalized)
    setSelectedAmount(null)
  }

  function toggleAmountUnit() {
    if (!asset) return
    if (!amount) {
      setAmountUnit(current => (current === 'usd' ? 'token' : 'usd'))
      return
    }
    if (amountUnit === 'usd') {
      const next = usdToToken(amount, price, asset.decimals)
      if (next === null) return
      setAmount(next)
      setAmountUnit('token')
    } else {
      const next = tokenAmount === null ? null : tokenToUsd(tokenAmount, price)
      if (next === null) return
      setAmount(next)
      setAmountUnit('usd')
    }
    setSelectedAmount(null)
  }

  function selectMax() {
    if (!asset) return
    setAmountUnit('token')
    setAmount(asset.available)
    setSelectedAmount(null)
  }

  function selectPreset(value: string) {
    setAmountUnit('usd')
    setSelectedAmount(value)
    setAmount(Number(value).toFixed(2))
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
    if (
      amountUnit === 'token' &&
      amount &&
      !isDepositTokenAmountInput(amount, item.asset.decimals)
    ) {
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
    selectPreset,
    presetTokenAmount,
    selectAsset,
    prepare,
    confirm,
    cancelReview
  }
}
