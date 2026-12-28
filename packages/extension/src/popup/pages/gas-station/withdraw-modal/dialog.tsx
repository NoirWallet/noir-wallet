import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import { formatDecimalAmount, isAmountDraft } from '@/lib/number-format'
import {
  isGasStationWithdrawRecipient,
  normalizeGasStationWithdrawRecipient
} from '@/lib/gas-station-withdrawal-recipient'
import { localizeGasStationMessage } from '../localize'
import { Dialog, DialogContent, DialogTitle } from '../../../components/ui/dialog'
import { gasStationBalanceScope, gasStationNetworkScope } from '@/store/gas-station-store'
import { isMainWalletWithdrawalAccount } from '@/lib/gas-station-withdrawal-eligibility'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/lib/gas-station-primary-account'
import { useGasStationAccountScope } from '../hooks/use-gas-station-account-scope'
import type { GasStationChain } from '../api/endpoints'
import { gasStationApi } from '../api/popup-client'
import { useAccountBindings } from '../hooks/use-account-bindings'
import { useBalance } from '../hooks/use-balance'
import { useChains } from '../hooks/use-chains'
import { useWithdraw } from '../hooks/use-withdraw'
import { useWithdrawCatalog, useWithdrawQuote } from '../hooks/use-withdraw-quote'
import { HistoryLoadingIcon } from '../icons/history-loading'
import {
  boundGasStationWithdrawAddresses,
  boundGasStationWithdrawFamilies,
  defaultGasStationWithdrawAsset,
  defaultGasStationWithdrawRecipient,
  filterGasStationWithdrawAssetsByBoundFamilies,
  filterGasStationWithdrawAssetsForAccount,
  listGasStationWithdrawAssets,
  type GasStationWithdrawAsset
} from './assets'
import { GasStationWithdrawAmount } from './amount'
import { GasStationWithdrawDestination } from './destination'
import { WITHDRAW_USD_DECIMALS } from './quote'
import { GasStationWithdrawReview } from './review'
import { GasStationWithdrawTokenSelector } from './token-selector'

const units = (value: string): bigint => {
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 1_000_000n +
    BigInt((fraction + '000000').slice(0, 6))
  return negative ? -magnitude : magnitude
}

function estimatedReceiveLabel(amountOutFormatted: string, symbol: string): string {
  return `${formatDecimalAmount(amountOutFormatted, { maximumFractionDigits: 6 })} ${symbol}`.trim()
}

function reviewDisplay(
  intent: { chain?: string; token?: string; asset_id?: string },
  assets: readonly GasStationWithdrawAsset[],
  fallback?: GasStationWithdrawAsset
) {
  if (intent.asset_id) {
    const asset = assets.find(item => item.kind === 'asset' && item.assetId === intent.asset_id)
    return {
      symbol: asset?.symbol ?? fallback?.symbol ?? intent.asset_id,
      chainLabel: asset?.chainLabel ?? fallback?.chainLabel ?? ''
    }
  }
  const asset = assets.find(
    item => item.kind === 'stablecoin' && item.chain === intent.chain && item.token === intent.token
  )
  return {
    symbol: asset?.symbol ?? intent.token ?? fallback?.symbol ?? '',
    chainLabel: asset?.chainLabel ?? intent.chain?.toUpperCase() ?? fallback?.chainLabel ?? ''
  }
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
  const isMainAccount =
    !!activeAccount &&
    isMainWalletWithdrawalAccount({
      mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(catalog)?.walletId,
      keyDomainId: activeAccount.walletId
    })
  const canWithdraw =
    !contextChanging &&
    !!activeAccount &&
    activeAccount.walletId === walletId &&
    activeAccount.accountId === accountId &&
    !!walletId &&
    !!accountId
  const scope =
    canWithdraw && walletId && accountId
      ? gasStationBalanceScope(network, walletId, accountId)
      : null
  const balanceScope = walletId ? gasStationNetworkScope(network) : null
  const { chains } = useChains(gasStationApi)
  const { catalog: tokenCatalog, catalogLoading } = useWithdrawCatalog(open)
  const accountBindings = useAccountBindings(
    open ? gasStationApi : null,
    open ? scope : null,
    activeAccount
  )
  const { balance, refresh: refreshBalance } = useBalance(open ? gasStationApi : null, balanceScope)
  const withdrawal = useWithdraw(scope, open && canWithdraw, () => {
    void refreshBalance()
    onUpdate?.()
  })
  const [amount, setAmount] = useState('')
  const [assetKey, setAssetKey] = useState('')
  const [recipient, setRecipient] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const recipientAssetKey = useRef('')
  const recipientEdited = useRef(false)
  const assets = useMemo(() => {
    const listed = listGasStationWithdrawAssets({
      chains: chains ?? [],
      catalog: tokenCatalog,
      network
    })
    const visible = !isMainAccount
      ? listed
      : !accountBindings.result
        ? listed.filter(asset => asset.kind === 'asset')
        : filterGasStationWithdrawAssetsByBoundFamilies(
            listed,
            boundGasStationWithdrawFamilies(accountBindings.result.items)
          )
    return filterGasStationWithdrawAssetsForAccount(visible, isMainAccount)
  }, [accountBindings.result, chains, isMainAccount, tokenCatalog, network])
  const selectedAsset =
    assets.find(item => item.key === assetKey) ?? defaultGasStationWithdrawAsset(assets)
  const chain: GasStationChain | undefined =
    selectedAsset?.kind === 'stablecoin'
      ? (chains ?? []).find(item => item.chain === selectedAsset.chain)
      : undefined
  const boundAddresses = useMemo(
    () =>
      selectedAsset && accountBindings.result
        ? boundGasStationWithdrawAddresses(accountBindings.result.items, selectedAsset.family)
        : [],
    [accountBindings.result, selectedAsset]
  )
  const defaultRecipient =
    selectedAsset && (selectedAsset.kind !== 'stablecoin' || accountBindings.result)
      ? defaultGasStationWithdrawRecipient({
          account: activeAccount,
          asset: selectedAsset,
          network,
          boundAddresses
        })
      : ''
  const editableRecipient = selectedAsset?.kind === 'asset'
  const normalizedRecipient =
    selectedAsset && recipient
      ? normalizeGasStationWithdrawRecipient(selectedAsset.family, recipient)
      : ''
  const recipientValid = Boolean(
    selectedAsset &&
    recipient &&
    (selectedAsset.kind === 'stablecoin'
      ? boundAddresses.includes(normalizedRecipient)
      : isGasStationWithdrawRecipient(selectedAsset.family, recipient))
  )
  const destination = recipientValid ? normalizedRecipient : ''
  const recipientInvalid = Boolean(recipient && selectedAsset && !recipientValid)
  useEffect(() => {
    if (!open) {
      setRecipient('')
      recipientAssetKey.current = ''
      recipientEdited.current = false
      return
    }
    if (withdrawal.review || !selectedAsset) return
    if (recipientAssetKey.current === selectedAsset.key) {
      if (recipientEdited.current) return
      if (!recipient && defaultRecipient) setRecipient(defaultRecipient)
      else if (
        selectedAsset.kind === 'stablecoin' &&
        recipient &&
        !boundAddresses.includes(
          normalizeGasStationWithdrawRecipient(selectedAsset.family, recipient)
        )
      )
        setRecipient(defaultRecipient)
      return
    }
    recipientAssetKey.current = selectedAsset.key
    recipientEdited.current = false
    setRecipient(defaultRecipient)
  }, [boundAddresses, defaultRecipient, open, recipient, selectedAsset, withdrawal.review])
  useEffect(() => {
    const intent = withdrawal.review?.intent
    if (!intent) return
    const recovered =
      'asset_id' in intent
        ? assets.find(item => item.kind === 'asset' && item.assetId === intent.asset_id)
        : assets.find(
            item =>
              item.kind === 'stablecoin' &&
              item.chain === intent.chain &&
              item.token === intent.token
          )
    if (recovered) {
      setAssetKey(recovered.key)
      recipientAssetKey.current = recovered.key
    }
    setRecipient(intent.recipient)
    setAmount(intent.amount)
  }, [assets, withdrawal.review])
  const quote = useWithdrawQuote({
    open,
    network,
    catalog: tokenCatalog,
    catalogLoading,
    chain,
    asset: selectedAsset,
    amount,
    recipient: destination
  })
  const amountError = !isAmountDraft(amount, WITHDRAW_USD_DECIMALS)
    ? t('swap.invalidAmount')
    : quote.quoteError && localizeGasStationMessage(quote.quoteError, t)
  const amountUnits = quote.amountRaw === null ? null : BigInt(quote.amountRaw)
  const canContinue =
    !!scope &&
    !!selectedAsset &&
    !!destination &&
    !!balance &&
    amountUnits !== null &&
    units(balance.debt) === 0n &&
    amountUnits <= units(balance.available) &&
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
  const review = withdrawal.review
    ? reviewDisplay(withdrawal.review.intent, assets, selectedAsset)
    : null
  return (
    <>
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
                  asset={selectedAsset}
                  onSelectAsset={() => setPickerOpen(true)}
                />
              </div>
              <GasStationWithdrawDestination
                asset={selectedAsset}
                destination={recipient}
                boundAddresses={boundAddresses}
                editable={editableRecipient}
                invalid={recipientInvalid}
                onDestinationChange={value => {
                  recipientEdited.current = true
                  setRecipient(value)
                }}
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
                    estimatedReceiveLabel(
                      quote.shownQuote.amountOutFormatted,
                      selectedAsset?.symbol ?? ''
                    )
                  ) : (
                    `— ${selectedAsset?.symbol ?? ''}`.trim()
                  )}
                </span>
              </div>
              {selectedAsset?.kind === 'stablecoin' &&
                chain &&
                amountUnits !== null &&
                amountUnits > units(chain.withdraw_max_usd) && (
                  <p role="status">{t('gasStation.manualReview')}</p>
                )}
              {amountError && (
                <p role="alert" className="mt-3 text-sm text-[#FFB5B5]">
                  {amountError}
                </p>
              )}
              {accountBindings.error && (
                <p role="alert">
                  {localizeGasStationMessage('Unable to verify bound addresses', t)}
                </p>
              )}
              {withdrawal.error && (
                <p role="alert">{localizeGasStationMessage(withdrawal.error, t)}</p>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!selectedAsset || !canContinue) return
                  void withdrawal.prepare(
                    selectedAsset.kind === 'stablecoin'
                      ? {
                          chain: selectedAsset.chain,
                          token: selectedAsset.token,
                          recipient: destination,
                          amount
                        }
                      : {
                          asset_id: selectedAsset.assetId,
                          recipient: destination,
                          amount
                        }
                  )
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
              symbol={review?.symbol ?? ''}
              chainLabel={review?.chainLabel ?? ''}
              estimatedReceive={
                quote.shownQuote
                  ? estimatedReceiveLabel(quote.shownQuote.amountOutFormatted, review?.symbol ?? '')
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
      <GasStationWithdrawTokenSelector
        open={pickerOpen}
        loading={accountBindings.loading || (catalogLoading && assets.length === 0)}
        assets={assets}
        selectedKey={selectedAsset?.key}
        onOpenChange={setPickerOpen}
        onSelect={asset => setAssetKey(asset.key)}
      />
    </>
  )
}
