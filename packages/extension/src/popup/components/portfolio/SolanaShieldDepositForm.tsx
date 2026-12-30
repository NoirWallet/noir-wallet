import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { externalShieldDepositFailureMessage } from '@/core/services/confidential-funding/confidential-external-deposit'
import { useTranslation, type Translator } from '@/i18n'
import { formatSortAddress, formatSymbol } from '@/lib/format'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { AmountInput } from '@/popup/components/ui/amount-input'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useSwapTokenCatalog } from '@/popup/hooks/useSwapTokenCatalog'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  externalShieldDepositClient,
  type ExternalShieldDeposit
} from '@/popup/services/confidential-funding-client'
import type { ShieldFundsFormState } from '@/popup/services/shield-funds-route'
import {
  canShieldSolanaFromPublic,
  listSolanaShieldDepositAssets,
  solanaShieldDepositMaximumRaw,
  solanaShieldRefundAddress,
  type SolanaShieldDepositAsset
} from '@/popup/services/solana-shield-deposit'
import {
  solanaWalletClient,
  type SolanaTransferReview
} from '@/popup/services/solana-wallet-client'
import { useWalletStore } from '@/store/wallet-store'
import {
  handoffWalletConfirm,
  usesWalletSigning,
  runWalletConfirm
} from '@/popup/services/wallet-signing'
import { getSwapQuoteNotice } from '@/popup/services/swap-quote-error-message'
import { signingFailureMessage } from '@/popup/services/signing-error'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { currentWalletRoute, needsHardwareWalletTab } from '@/popup/services/shield-hardware-tab'

const SOL_DECIMALS = 9

type Prepared = Readonly<{ deposit: ExternalShieldDeposit; transfer: SolanaTransferReview }>

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 text-sm">
      <span className="text-muted">{label}</span>
      <span className="text-right font-medium break-all">{children}</span>
    </div>
  )
}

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
  preparedRef.current = prepared

  useEffect(() => {
    onStateChange?.({ busy, reviewing: Boolean(prepared), fullHeight: false })
  }, [busy, onStateChange, prepared])

  // A review left open holds a prepared transfer; release it when the form goes away.
  useEffect(
    () => () => {
      const pending = preparedRef.current
      if (pending)
        void solanaWalletClient.rejectTransfer(pending.transfer.graph.root.id).catch(() => {})
    },
    []
  )

  const header = (
    <PageHeader
      title={
        item
          ? t('transaction.shieldAsset', { symbol: formatSymbol(item.asset.metadata.symbol) })
          : t('portfolio.shield')
      }
      showBack
      backDisabled={busy}
      onBack={() => void back()}
    />
  )

  if (!item || !effective) {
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
  const maximumRaw = solanaShieldDepositMaximumRaw(item)
  let amountRaw: bigint | null = null
  try {
    amountRaw = amount ? BigInt(parseDisplayUnitAmount(amount, decimals)) : null
  } catch {
    amountRaw = null
  }
  const amountError =
    amount && amountRaw === null
      ? t('swap.invalidAmount')
      : amountRaw !== null && amountRaw > maximumRaw
        ? item.native
          ? t('transaction.exceedsAfterReserve')
          : t('transaction.exceedsBalance')
        : null

  async function back() {
    if (busy) return
    const pending = preparedRef.current
    if (pending) {
      setPrepared(null)
      setError(null)
      await solanaWalletClient.rejectTransfer(pending.transfer.graph.root.id).catch(() => {})
      return
    }
    onBack?.()
  }

  async function review() {
    if (
      !item ||
      !effective ||
      !refundAddress ||
      amountRaw === null ||
      amountRaw <= 0n ||
      amountError
    )
      return
    setBusy(true)
    setError(null)
    try {
      const deposit = await externalShieldDepositClient.create({
        network,
        keyDomainId: effective.walletId,
        accountId: effective.accountId,
        source: {
          chainId: item.chain.id,
          chainName: item.chain.displayName,
          assetId: item.asset.asset.id,
          protocolAssetId: item.token.assetId,
          amountRaw: amountRaw.toString()
        },
        refundAddress,
        requestId: crypto.randomUUID()
      })
      if (
        deposit.keyDomainId !== effective.walletId ||
        deposit.accountId !== effective.accountId ||
        deposit.source.assetId !== item.asset.asset.id ||
        deposit.amountRaw !== amountRaw.toString() ||
        deposit.refundAddress !== refundAddress ||
        deposit.phase !== 'awaiting-payment' ||
        deposit.depositMemo
      ) {
        throw new Error('Shield deposit quote does not match this transfer')
      }
      const transfer = await solanaWalletClient.prepareTransfer({
        assetId: item.asset.asset.id,
        recipient: deposit.depositAddress,
        amountRaw: deposit.amountRaw
      })
      setPrepared({ deposit, transfer })
    } catch (cause) {
      setError(failureMessage(cause, t))
    } finally {
      setBusy(false)
    }
  }

  async function confirm() {
    const pending = preparedRef.current
    if (!pending) return
    if (Date.now() >= pending.deposit.expiresAt) {
      setError(t('transaction.depositExpired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
      if (await handoffWalletConfirm(hostedSigning)) return
      await runWalletConfirm(hostedSigning, () =>
        solanaWalletClient.approveTransfer(
          pending.transfer.graph.root.id,
          pending.transfer.review.payloadFingerprint.digestHex
        )
      )
      preparedRef.current = null
      setPrepared(null)
      setSent(pending.deposit)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('transaction.notSent'))
    } finally {
      setBusy(false)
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
        <div className="flex flex-1 flex-col gap-3 px-5 py-4">
          <Row label={t('common.send')}>
            {formatBaseUnitDecimalAmount(deposit.amountRaw, decimals)} {symbol}
          </Row>
          <Row label={t('send.from')}>{formatSortAddress(refundAddress ?? '')}</Row>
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
          <p className="text-xs text-muted">
            {t('transaction.depositRefund', { address: formatSortAddress(refundAddress ?? '') })}
          </p>
          {error && <InlineError message={error} />}
          <div className="mt-auto">
            <Button className="w-full" isLoading={busy} onClick={() => void confirm()}>
              {t('common.confirm')}
            </Button>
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
          <Button
            size="xs"
            variant="outline"
            disabled={busy || maximumRaw <= 0n}
            onClick={() => setAmount(formatBaseUnitDecimalAmount(maximumRaw, decimals))}
          >
            {t('send.max')}
          </Button>
        </div>
        <p className="text-xs text-muted">
          {t('transaction.publicToShield', { network: item.chain.displayName })}
        </p>
        {!refundAddress && <InlineError message={t('transaction.noSolanaRefund')} />}
        {amountError && <InlineError message={amountError} />}
        {error && <InlineError message={error} />}
        <div className="mt-auto">
          <Button
            className="w-full"
            isLoading={busy}
            disabled={
              !refundAddress || amountRaw === null || amountRaw <= 0n || Boolean(amountError)
            }
            onClick={() => void review()}
          >
            {t('transaction.review')}
          </Button>
        </div>
      </div>
    </div>
  )
}
