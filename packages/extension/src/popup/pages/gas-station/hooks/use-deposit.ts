import { useEffect, useRef, useState } from 'react'
import Big from '@/lib/big'
import type { QuoteResult } from '@/core/services/intents-api'
import { receiveTargetsClient } from '@/popup/services/receive-targets-client'
import { swapTokenCatalogClient } from '@/popup/services/swap-token-catalog-client'
import { gasStationApi } from '../api/endpoints'
import { useChains } from './use-chains'
import { findAssetPrice } from '@/core/prices'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useAssetPrices } from '@/popup/hooks/useAssetPrices'
import { usePortfolioSnapshot, useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { toast } from '@/store/toast-store'
import { useWalletStore } from '@/store/wallet-store'
import {
  gasStationBalanceScope,
  selectGasStationDepositTarget,
  useGasStationBindingStore,
  useGasStationChainStore
} from '@/store/gas-station-store'
import {
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution
} from '@/popup/services/quote-deposit-transfer-client'
import {
  approveGasStationDepositSend,
  prepareGasStationDepositSend,
  rejectGasStationDepositSend,
  type PreparedDepositSend
} from '../deposit-modal/send'
import { listDepositAssets, usdToToken, type DepositAsset } from '../deposit-modal/deposit-assets'
import { fetchGasStationDepositQuote, resolveGasStationDepositPair } from '../deposit-modal/quote'

interface UseDepositOptions {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}

export function useDeposit({ open, onOpenChange, onUpdate }: UseDepositOptions) {
  const [amount, setAmount] = useState('')
  const [selectedAmount, setSelectedAmount] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selectedAsset, setSelectedAsset] = useState<{
    asset: DepositAsset
    walletId: string
    accountId: string
    context: string
  } | null>(null)
  const { activeAccount, contextChanging } = useActiveAccountNetworks()
  const network = useWalletStore(state => state.currentNetwork)
  const walletId = useWalletStore(state => state.currentWalletId)
  const accountId = useWalletStore(state => state.currentAccountId)
  const validScope =
    !contextChanging &&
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
  const currentRequestRef = useRef<string | null>(null)
  const openRef = useRef(open)
  openRef.current = open
  const [busy, setBusy] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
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
  const [quoteState, setQuoteState] = useState<{ key: string; quote: QuoteResult } | null>(null)
  const [quoteLoadingKey, setQuoteLoadingKey] = useState<string | null>(null)
  const [quoteError, setQuoteError] = useState<{ key: string; message: string } | null>(null)
  const assets = listDepositAssets(validScope ? portfolio.model : null, { network, zcash })
  const asset = selectedAsset
    ? validScope && selectedInContext
      ? (assets.find(item => item.assetId === selectedAsset.asset.assetId) ?? null)
      : null
    : (assets.find(item => item.symbol === 'ZEC' && item.available !== '0') ??
      assets.find(item => item.available !== '0') ??
      null)
  const price = asset ? (findAssetPrice(prices, asset.assetId)?.priceUsd ?? null) : null
  const tokenAmount = asset ? usdToToken(amount || '0', price, asset.decimals) : null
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
  const pair =
    ownedSelection && asset && portfolio.model && depositTarget && catalog.length
      ? resolveGasStationDepositPair({
          assetId: asset.assetId,
          network,
          portfolio: portfolio.model,
          catalog,
          target: depositTarget
        })
      : null
  const target =
    receiveTargets?.scope === scope
      ? receiveTargets.targets?.targets.find(item => item.chain.id === asset?.chainId)
      : null
  const family = target?.chain.family
  const refundTo = target && target.kind === family ? target.address : ''
  const normalizedRefund = family === 'evm' || family === 'near' ? refundTo.toLowerCase() : refundTo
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
  const quoteEligible = Boolean(
    open &&
    scope &&
    ownedSelection &&
    asset &&
    portfolio.model &&
    chains &&
    depositTarget &&
    pair &&
    family &&
    normalizedRefund &&
    quoteAmount &&
    quoteAmount !== '0' &&
    target &&
    (family === 'evm' || family === 'solana' || family === 'near')
  )
  const quoteLoading = Boolean(
    quoteEligible &&
    !shownQuote &&
    quoteError?.key !== quoteKey &&
    (quoteLoadingKey === quoteKey || quoteState?.key !== quoteKey)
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
  const activeRequestKey = JSON.stringify([
    scope,
    asset?.assetId,
    quoteAmount,
    quoteKey,
    depositTarget?.recipient
  ])
  currentRequestRef.current = activeRequestKey
  const reviewActive = preparedKey === activeRequestKey ? preparedSend : null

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

  // Quote requests are keyed by the reviewed inputs, not by changing portfolio/catalog object identity.
  // A failed request is not automatically retried on every render; changing inputs permits a fresh quote.
  useEffect(() => {
    if (!quoteEligible) return
    const controller = new AbortController()
    setQuoteLoadingKey(quoteKey)
    const timer = window.setTimeout(() => {
      void fetchGasStationDepositQuote({
        assetId: asset!.assetId,
        network,
        portfolio: portfolio.model!,
        catalog,
        target: depositTarget,
        amount: quoteAmount!,
        refundTo: normalizedRefund,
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
    if (!preparedSend || (open && preparedKey === activeRequestKey)) return
    preparedRef.current = null
    setPreparedSend(null)
    setPreparedKey(null)
    if (!busyRef.current) void rejectGasStationDepositSend(preparedSend).catch(() => {})
  }, [open, preparedSend, preparedKey, activeRequestKey])

  async function report(address: string, expectedScope: string) {
    const state = useWalletStore.getState()
    if (
      !validScope ||
      expectedScope !== scope ||
      state.currentNetwork !== network ||
      state.currentWalletId !== walletId ||
      state.currentAccountId !== accountId
    )
      throw new Error('Wallet changed; return to this account before reporting')
    return gasStationApi.reportDeposit({ deposit_address: address })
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
      !normalizedRefund ||
      network !== 'mainnet'
    )
      return
    busyRef.current = true
    setBusy(true)
    setSendError(null)
    try {
      const bindingStore = useGasStationBindingStore.getState()
      if (!bindingStore.hasVerifiedBinding(scope, family, normalizedRefund)) {
        const bindings = await gasStationApi.bindings([`${family}:${normalizedRefund}`])
        const binding = bindings.items.find(
          item =>
            item.chain_family === family &&
            (family === 'solana'
              ? item.address === normalizedRefund
              : item.address.toLowerCase() === normalizedRefund)
        )
        if (!binding?.bound) {
          const response: unknown = await chrome.runtime.sendMessage({
            type: 'GAS_STATION_BIND_ADDRESS',
            family,
            address: normalizedRefund
          })
          if (
            !response ||
            typeof response !== 'object' ||
            !('result' in response) ||
            !response.result ||
            typeof response.result !== 'object' ||
            !('bound' in response.result) ||
            response.result.bound !== true
          )
            throw new Error(
              'Unable to bind this refund address. Verify the active account and try again.'
            )
        }
        if (
          !openRef.current ||
          currentRequestRef.current !== activeRequestKey ||
          useWalletStore.getState().currentNetwork !== network ||
          useWalletStore.getState().currentWalletId !== selectedWalletId ||
          useWalletStore.getState().currentAccountId !== selectedAccountId
        )
          throw new Error('Deposit selection or account changed during binding verification')
        bindingStore.setVerifiedBinding(scope, family, normalizedRefund)
      }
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
            return (
              state.currentNetwork === network &&
              state.currentWalletId === selectedWalletId &&
              state.currentAccountId === selectedAccountId
            )
          }
        },
        assetId: asset.assetId,
        amountRaw: quoteAmount,
        quote: quoteState.quote,
        source: boundSource
      })
      if (
        !openRef.current ||
        currentRequestRef.current !== activeRequestKey ||
        !send.context.isActive()
      ) {
        await rejectGasStationDepositSend(send)
        return
      }
      preparedRef.current = send
      setPreparedSend(send)
      setPreparedKey(activeRequestKey)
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
    setSendError(null)
    try {
      const submission = await approveGasStationDepositSend(send)
      if (submission.value.status !== 'broadcast') {
        preparedRef.current = null
        setPreparedSend(null)
        setPreparedKey(null)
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
      setSendError(null)
      toast.success('Deposit submitted', 'Your deposit is awaiting confirmation.')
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
        console.log(error)
      }
      setPendingReport(null)
    } catch (error) {
      preparedRef.current = null
      setPreparedSend(null)
      setPreparedKey(null)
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
      setSelectedAmount(null)
      setPickerOpen(false)
      setSelectedAsset(null)
    }
  }, [open])

  function changeAmount(value: string) {
    const normalized = value.startsWith('.') ? `0${value}` : value
    if (normalized !== '' && !/^(?:0|[1-9]\d*)(?:\.\d{0,2})?$/.test(normalized)) return
    setAmount(normalized)
    setSelectedAmount(null)
  }

  function selectPreset(value: string) {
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
    selectedAmount,
    pickerOpen,
    setPickerOpen,
    asset,
    selectedAsset,
    tokenAmount,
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
    selectPreset,
    presetTokenAmount,
    selectAsset,
    prepare,
    confirm,
    cancelReview
  }
}
