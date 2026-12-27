import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from '@/i18n'
import { isAmountDraft } from '@/lib/number-format'
import { localizeGasStationMessage } from '@/services/gas-station/localize'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { gasStationBalanceScope, gasStationNetworkScope } from '@/store/gas-station-store'
import { isMainWalletWithdrawalAccount } from '@/lib/gas-station-withdrawal-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { selectGasStationWithdrawAddresses } from '@/lib/gas-station-withdrawal-addresses'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import type { GasStationChain } from '@/core/gas-station/catalog-types'
import type { Binding } from '@/services/gas-station/api/endpoints'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { ensureGasStationAddressBound } from '@/services/gas-station/ensure-binding'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { useWithdraw } from '../hooks/use-withdraw'
import { useWithdrawQuote } from '../hooks/use-withdraw-quote'
import { HistoryLoadingIcon } from '../icons/history-loading'
import { GasStationWithdrawAmount } from './amount'
import { GasStationWithdrawDestination } from './destination'
import { WITHDRAW_USD_DECIMALS } from '@/services/gas-station/withdraw-quote'
import { GasStationWithdrawReview } from './review'

const units = (value: string): bigint => {
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 1_000_000n +
    BigInt((fraction + '000000').slice(0, 6))
  return negative ? -magnitude : magnitude
}
export function GasStationWithdrawDialog({
  open,
  onOpenChange,
  onUpdate
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdate?: () => void
}) {
  const { t } = useTranslation()
  const { activeAccount, catalog, contextChanging, walletId, accountId, network } =
    useGasStationAccountScope()
  const canWithdraw =
    !!activeAccount &&
    isMainWalletWithdrawalAccount({
      mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(catalog)?.walletId,
      keyDomainId: activeAccount.walletId
    })
  const scope =
    !contextChanging &&
    canWithdraw &&
    activeAccount?.walletId === walletId &&
    activeAccount.accountId === accountId &&
    walletId &&
    accountId
      ? gasStationBalanceScope(network, walletId, accountId)
      : null
  const balanceScope = walletId ? gasStationNetworkScope(network) : null
  const { chains } = useChains(gasStationApi)
  const { balance, refresh: refreshBalance } = useBalance(open ? gasStationApi : null, balanceScope)
  const withdrawal = useWithdraw(scope, open && canWithdraw, () => {
    void refreshBalance()
    onUpdate?.()
  })
  const [amount, setAmount] = useState('')
  const [chainName, setChainName] = useState('')
  const [asset, setAsset] = useState<'USDT' | 'USDC'>('USDT')
  const [bindings, setBindings] = useState<Binding[] | null>(null)
  const [error, setError] = useState('')
  const eligible = useMemo(
    () =>
      (chains ?? []).filter(
        chain =>
          chain.withdraw_enabled &&
          ['evm', 'solana', 'near'].includes(chain.chain_family) &&
          chain.tokens.some(
            token => token.withdraw_enabled && (token.symbol === 'USDC' || token.symbol === 'USDT')
          )
      ),
    [chains]
  )
  const chain: GasStationChain | undefined =
    eligible.find(item => item.chain === chainName) ?? (!chainName ? eligible[0] : undefined)
  const assets =
    chain?.tokens.filter(
      token => token.withdraw_enabled && (token.symbol === 'USDC' || token.symbol === 'USDT')
    ) ?? []
  const selectedAsset = assets.some(item => item.symbol === asset)
    ? asset
    : assets.find(item => item.symbol === 'USDT' || item.symbol === 'USDC')?.symbol
  const selectedToken = selectedAsset === 'USDT' || selectedAsset === 'USDC' ? selectedAsset : null
  const addresses = useMemo(
    () =>
      !activeAccount || !chain
        ? []
        : [
            ...new Set(
              activeAccount.networks
                .filter(item => item.chain.family === chain.chain_family)
                .flatMap(item =>
                  selectGasStationWithdrawAddresses(chain.chain_family, item.addresses)
                )
            )
          ],
    [activeAccount, chain]
  )
  useEffect(() => {
    if (!open || !scope || !chain || addresses.length === 0) {
      setBindings(null)
      return
    }
    const controller = new AbortController()
    setBindings(null)
    setError('')
    void gasStationApi
      .bindings(
        addresses.map(value => `${chain.chain_family}:${value}`),
        controller.signal
      )
      .then(async result => {
        if (controller.signal.aborted) return
        const unbound = addresses.filter(
          address =>
            !result.items.some(
              item =>
                item.bound && item.chain_family === chain.chain_family && item.address === address
            )
        )
        if (unbound.length === 0 || !scope) {
          setBindings(result.items)
          return
        }
        try {
          for (const address of unbound) {
            await ensureGasStationAddressBound({
              scope,
              family: chain.chain_family as 'evm' | 'solana' | 'near',
              address,
              api: gasStationApi,
              signal: controller.signal
            })
          }
          const verified = await gasStationApi.bindings(
            addresses.map(value => `${chain.chain_family}:${value}`),
            controller.signal
          )
          if (!controller.signal.aborted) setBindings(verified.items)
        } catch {
          if (!controller.signal.aborted) {
            setBindings(result.items)
            setError('Unable to bind this address')
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Unable to verify bound addresses')
      })
    return () => controller.abort()
  }, [open, scope, chain, addresses])
  const bound = addresses.filter(address =>
    bindings?.some(
      item => item.bound && item.chain_family === chain?.chain_family && item.address === address
    )
  )
  const destination = bound[0] ?? ''
  const quote = useWithdrawQuote({
    open,
    network,
    chain,
    token: selectedToken,
    amount,
    recipient: destination
  })
  const amountError = !isAmountDraft(amount, WITHDRAW_USD_DECIMALS)
    ? t('swap.invalidAmount')
    : quote.quoteError && localizeGasStationMessage(quote.quoteError, t)
  const amountUnits = quote.amountRaw === null ? null : BigInt(quote.amountRaw)
  const canContinue =
    !!scope &&
    !!chain &&
    !!destination &&
    !!balance &&
    amountUnits !== null &&
    units(balance.debt) === 0n &&
    amountUnits <= units(balance.available) &&
    !!selectedToken &&
    quote.quoteReady &&
    !quote.quoteLoading
  const close = () => {
    if (withdrawal.busy || withdrawal.retryPending) return
    if (withdrawal.review) withdrawal.cancel()
    onOpenChange(false)
  }
  const confirmWithdrawal = () => {
    void withdrawal.confirm().then(submitted => {
      if (!submitted) return
      withdrawal.reset()
      onOpenChange(false)
    })
  }
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) close()
        else onOpenChange(true)
      }}
    >
      <DialogContent
        position="bottom"
        scroll="body"
        showCloseButton={false}
        className="gap-0 rounded-none border-0 bg-[#1E1E27] px-4 pb-[19px] pt-[18px] text-white shadow-none"
      >
        <div className="flex h-[34px] items-start justify-between px-1">
          <DialogTitle className="text-lg font-medium leading-[23px]">
            {withdrawal.review ? t('gasStation.confirmWithdrawal') : t('portfolio.withdraw')}
          </DialogTitle>
          <button
            type="button"
            onClick={close}
            className="flex size-6 items-center justify-center text-white"
            aria-label={t('gasStation.closeWithdrawal')}
          >
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
              <path
                d="M1 1 11 11M11 1 1 11"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        {!withdrawal.review ? (
          <>
            <div className="mt-[18px]">
              <GasStationWithdrawAmount
                amount={amount}
                available={balance?.available ?? null}
                onAmountChange={setAmount}
                asset={selectedToken ?? asset}
                assets={assets.map(item => item.symbol)}
                onAssetChange={setAsset}
              />
            </div>
            <GasStationWithdrawDestination
              chains={eligible}
              chain={chain}
              onChainChange={setChainName}
              destination={destination}
            />
            <div className="mt-[13px] flex items-center justify-between text-sm leading-[18px]">
              <span className="text-[#A7A9AF]">{t('gasStation.estReceive')}</span>
              <span className="font-medium">
                {quote.quoteLoading ? (
                  <span
                    role="status"
                    aria-label={t('gasStation.loadingWithdrawalQuote')}
                    className="inline-flex items-center justify-end"
                  >
                    <HistoryLoadingIcon />
                  </span>
                ) : quote.shownQuote ? (
                  `${quote.shownQuote.amountOutFormatted} ${selectedToken ?? 'USDT'}`
                ) : (
                  `— ${selectedToken ?? 'USDT'}`
                )}
              </span>
            </div>
            {chain && amountUnits !== null && amountUnits > units(chain.withdraw_max_usd) && (
              <p role="status">{t('gasStation.manualReview')}</p>
            )}
            {amountError && (
              <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
                {amountError}
              </p>
            )}
            {error && <p role="alert">{localizeGasStationMessage(error, t)}</p>}
            {withdrawal.error && (
              <p role="alert">{localizeGasStationMessage(withdrawal.error, t)}</p>
            )}
            <button
              type="button"
              onClick={() => {
                if (chain && selectedToken && canContinue)
                  void withdrawal.prepare({
                    chain: chain.chain,
                    token: selectedToken,
                    recipient: destination,
                    amount
                  })
              }}
              disabled={!canContinue || withdrawal.busy}
              className="mt-[28px] flex h-[45px] w-full items-center justify-center rounded-lg bg-[#00D18A] text-base font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
            >
              {withdrawal.busy ? t('gasStation.preparing') : t('portfolio.withdraw')}
            </button>
          </>
        ) : (
          <GasStationWithdrawReview
            intent={withdrawal.review.intent}
            estimatedReceive={
              quote.shownQuote
                ? `${quote.shownQuote.amountOutFormatted} ${withdrawal.review.intent.token}`
                : null
            }
            busy={withdrawal.busy}
            retryPending={withdrawal.retryPending}
            error={
              withdrawal.error ? localizeGasStationMessage(withdrawal.error, t) : withdrawal.error
            }
            onBack={withdrawal.cancel}
            onConfirm={confirmWithdrawal}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
