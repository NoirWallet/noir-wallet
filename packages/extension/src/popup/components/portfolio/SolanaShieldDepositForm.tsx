import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { externalShieldDepositFailureMessage } from '@/services/shield/funding/external-deposit'
import { useTranslation, type Translator } from '@/i18n'
import { formatSortAddress, formatSymbol } from '@/lib/format'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { AmountInput } from '@/popup/components/ui/amount-input'
import {
  SendFormActions,
  TransferMaximumButton
} from '@/popup/components/transaction/SendInputCards'
import { TransactionActionRow as Row } from '@/popup/components/transaction/TransactionActionReview'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import type { ExternalShieldDeposit } from '@/services/shield/funding/client'
import {
  isSolanaShieldReviewExpired,
  prepareSolanaShieldDeposit,
  sendSolanaShieldDeposit,
  type PreparedSolanaShieldDeposit as Prepared
} from '@/services/shield/funding/external-payment'
import type { ShieldFundsFormState } from '@/services/shield/funds-route'
import {
  canShieldSolanaFromPublic,
  listSolanaShieldDepositAssets,
  solanaShieldDepositAmount,
  solanaShieldRefundAddress,
  type SolanaShieldDepositAsset
} from '@/services/shield/solana-shield-deposit'
import { useWalletStore } from '@/store/wallet-store'
import { usesWalletSigning, runWalletConfirm } from '@/services/hardware/wallet-signing'
import { handoffWalletConfirm } from '@/popup/lib/wallet-signing'
import { getSwapQuoteNotice } from '@/services/swap/swap-quote-error-message'
import { signingFailureMessage } from '@/services/hardware/signing-error'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { currentWalletRoute, needsHardwareWalletTab } from '@/popup/lib/wallet-tab'

const SOL_DECIMALS = 9

function failureMessage(cause: unknown, t: Translator): string {
  const signing = signingFailureMessage(cause)
  if (signing) return signing
  const message = externalShieldDepositFailureMessage(cause)
  return (
    getSwapQuoteNotice(message, t) ||
    message ||
    (cause instanceof Error ? cause.message : t('transaction.shieldDepositFailed'))
  )
}

/**
 * Shields SOL or Solana USDC from the account's public Solana address in one step: a one-time
 * 1Click deposit address for the exact amount, refunding to that same address, then a wallet
 * transfer to it. Arrival is tracked by the external deposit monitor, as for Shield → Receive.
 */
export function SolanaShieldDepositForm({
  assetId,
  onBack,
  onStateChange
}: Readonly<{
  assetId: string
  onBack?: () => void
  onStateChange?: (state: ShieldFundsFormState) => void
}>) {
  const { t } = useTranslation()
  const network = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount } = useActiveAccountNetworks()
  const effective = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount
  })
  const { model } = useWalletAssets(effective?.walletId ?? null, effective?.accountId ?? null)
  const catalog = useSwapTokenCatalog(true)
  const enabled = canShieldSolanaFromPublic(activeAccount, network, __ENABLED_CHAIN_FEATURE_FLAGS__)
  const item = useMemo<SolanaShieldDepositAsset | null>(
    () =>
      (enabled ? listSolanaShieldDepositAssets(model, catalog ?? [], network) : []).find(
        row => row.asset.asset.id === assetId
      ) ?? null,
    [assetId, catalog, enabled, model, network]
  )
  const refundAddress = item ? solanaShieldRefundAddress(activeAccount, item.chain.id) : null

  const [amount, setAmount] = useState('')
  const [prepared, setPrepared] = useState<Prepared | null>(null)
  const [sent, setSent] = useState<ExternalShieldDeposit | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preparedRef = useRef<Prepared | null>(null)
  const operation = useRef<AbortController | null>(null)
  const amountState = item && solanaShieldDepositAmount(item, amount)
  const amountRaw = amountState?.amountRaw

  useEffect(() => {
    onStateChange?.({ busy, reviewing: Boolean(prepared), fullHeight: false })
  }, [busy, onStateChange, prepared])

  useLayoutEffect(() => {
    setPrepared(null)
    setSent(null)
    setError(null)
    setBusy(false)
    return () => {
      operation.current?.abort()
      operation.current = null
      void preparedRef.current?.cancel()
      preparedRef.current = null
    }
  }, [
    network,
    effective?.walletId,
    effective?.accountId,
    activeAccount?.walletId,
    activeAccount?.accountId,
    assetId,
    item?.token.assetId,
    item?.asset.metadata.decimals,
    refundAddress,
    amount
  ])

  useLayoutEffect(() => {
    if (amountRaw || !preparedRef.current) return
    operation.current?.abort()
    operation.current = null
    void preparedRef.current.cancel()
    preparedRef.current = null
    setPrepared(null)
    setBusy(false)
    setError(null)
  }, [amountRaw, prepared, busy])

  useEffect(() => {
    if (!prepared || busy) return
    const timer = setTimeout(
      () => {
        if (preparedRef.current === prepared && isSolanaShieldReviewExpired(prepared)) {
          setError(t('transaction.depositExpired'))
        }
      },
      Math.max(0, prepared.expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [busy, prepared, t])

  const header = (
    <PageHeader
      title={
        item
          ? t('transaction.shieldAsset', { symbol: formatSymbol(item.asset.metadata.symbol) })
          : t('portfolio.shield')
      }
      showBack
      backDisabled={busy}
      onBack={back}
    />
  )

  if (!item || !effective || !amountState) {
    return (
      <div className="flex h-full flex-col">
        {header}
        {model && catalog ? (
          <p className="px-5 py-6 text-sm text-muted">{t('transaction.shieldAssetUnavailable')}</p>
        ) : (
          <ListSkeleton rows={2} label={t('transaction.loadingBalance')} className="px-5 py-3" />
        )}
      </div>
    )
  }

  const { decimals, symbol: rawSymbol } = item.asset.metadata
  const symbol = formatSymbol(rawSymbol)
  const { maximumRaw, error: amountError } = amountState

  function back() {
    if (operation.current) return
    const pending = preparedRef.current
    if (pending) {
      preparedRef.current = null
      setPrepared(null)
      setError(null)
      void pending.cancel()
      return
    }
    onBack?.()
  }

  async function review() {
    if (operation.current || !item || !effective || !refundAddress || !amountRaw) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError(null)
    try {
      const pending = await prepareSolanaShieldDeposit({
        network,
        account: effective,
        activeAccount,
        item,
        amountRaw,
        refundAddress,
        signal: controller.signal
      })
      if (controller.signal.aborted || isSolanaShieldReviewExpired(pending)) {
        void pending.cancel()
        if (!controller.signal.aborted) setError(t('transaction.depositExpired'))
        return
      }
      preparedRef.current = pending
      setPrepared(pending)
    } catch (cause) {
      if (!controller.signal.aborted) setError(failureMessage(cause, t))
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null
        setBusy(false)
      }
    }
  }

  async function confirm() {
    const pending = preparedRef.current
    if (operation.current || !pending) return
    if (isSolanaShieldReviewExpired(pending)) {
      setError(t('transaction.depositExpired'))
      return
    }
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setError(null)
    try {
      const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
      if (await handoffWalletConfirm(hostedSigning)) return
      const submitted = await runWalletConfirm(hostedSigning, async () => {
        controller.signal.throwIfAborted()
        preparedRef.current = null
        return sendSolanaShieldDeposit(pending, activeAccount)
      })
      if (controller.signal.aborted) return
      if (!submitted) {
        preparedRef.current = pending
        setError(t('transaction.depositExpired'))
        return
      }
      setPrepared(null)
      setSent(pending.deposit)
    } catch (cause) {
      if (!controller.signal.aborted) {
        preparedRef.current = pending
        setError(cause instanceof Error ? cause.message : t('transaction.notSent'))
      }
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null
        setBusy(false)
      }
    }
  }

  if (needsHardwareWalletTab(usesWalletSigning(activeAccount?.walletSource))) {
    return (
      <div className="flex h-full flex-col">
        {header}
        <ShieldHardwareTabNotice path={currentWalletRoute()} surface="hardware-shield" />
      </div>
    )
  }

  if (sent) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title={t('transaction.shieldAsset', { symbol })} />
        <div className="flex flex-1 flex-col gap-4 px-5 py-4">
          <p className="text-sm">
            {t('transaction.sentToShield', {
              amount: formatBaseUnitDecimalAmount(sent.amountRaw, decimals),
              symbol
            })}
          </p>
          <Button className="w-full" onClick={() => onBack?.()}>
            {t('common.done')}
          </Button>
        </div>
      </div>
    )
  }

  if (prepared) {
    const { deposit, transfer } = prepared
    const feeLamports = transfer.review.summary.fields.feeLamports
    return (
      <div className="flex h-full flex-col">
        {header}
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
          <dl className="min-h-0 overflow-y-auto">
            <Row label={t('common.send')}>
              {formatBaseUnitDecimalAmount(deposit.amountRaw, decimals)} {symbol}
            </Row>
            <Row label={t('send.from')}>{formatSortAddress(deposit.refundAddress)}</Row>
            <Row label={t('transaction.shieldReceives')}>
              ≈ {formatBaseUnitDecimalAmount(deposit.expectedOutputRaw, decimals)} {symbol}
            </Row>
            <Row label={t('dapp.minimum')}>
              {formatBaseUnitDecimalAmount(deposit.minimumOutputRaw, decimals)} {symbol}
            </Row>
            <Row label={t('send.networkFee')}>
              {feeLamports === null
                ? t('portfolio.unavailable')
                : `${formatBaseUnitDecimalAmount(feeLamports, SOL_DECIMALS)} SOL`}
            </Row>
            <Row label={t('activity.depositAddress')}>
              {formatSortAddress(deposit.depositAddress)}
            </Row>
          </dl>
          <p className="text-xs text-muted">
            {t('transaction.depositRefund', { address: formatSortAddress(deposit.refundAddress) })}
          </p>
          {error && <InlineError message={error} />}
          <div className="mt-auto">
            <SendFormActions
              loading={busy}
              disabled={busy || isSolanaShieldReviewExpired(prepared)}
              continueLabel={t('common.confirm')}
              onContinue={() => void confirm()}
            />
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col">
      {header}
      <div className="flex flex-1 flex-col gap-3 px-5 py-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted">
            {t('send.amount')} ({symbol})
          </span>
          <AmountInput
            as={Input}
            decimals={decimals}
            placeholder="0.0"
            value={amount}
            disabled={busy}
            onValueChange={setAmount}
          />
        </label>
        <div className="flex items-center justify-between text-xs text-muted">
          <span>
            {t('transaction.available', {
              amount: formatBaseUnitDecimalAmount(maximumRaw, decimals),
              symbol
            })}
          </span>
          <TransferMaximumButton
            disabled={busy || maximumRaw <= 0n}
            onClick={() => setAmount(formatBaseUnitDecimalAmount(maximumRaw, decimals))}
          />
        </div>
        <p className="text-xs text-muted">
          {t('transaction.publicToShield', { network: item.chain.displayName })}
        </p>
        {!refundAddress && <InlineError message={t('transaction.noSolanaRefund')} />}
        {amountError && <InlineError message={t(amountError)} />}
        {error && <InlineError message={error} />}
        <div className="mt-auto">
          <SendFormActions
            loading={busy}
            disabled={busy || !refundAddress || !amountRaw}
            continueLabel={t('transaction.review')}
            onContinue={() => void review()}
          />
        </div>
      </div>
    </div>
  )
}
