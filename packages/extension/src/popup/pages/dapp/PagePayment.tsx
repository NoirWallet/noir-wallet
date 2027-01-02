import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import type { PagePaymentAsset, PagePaymentView } from '@/config/page-zec-payment'
import { useTranslation } from '@/i18n'
import {
  isExtensionPromptOpen,
  returnHomeAfterPrompt
} from '@/popup/services/extension-prompt-surface'
import {
  pagePaymentAmountRaw,
  payPageWithZec,
  readPagePayment
} from '@/popup/services/page-zec-payment'
import { ChainSelector } from '../../components/common/ChainSelector'
import { NetworkSelectorTrigger } from '../../components/common/NetworkSelectorTrigger'
import { PageHeader } from '../../components/common/PageHeader'
import { SiteIcon } from '../../components/dapp/PagePaymentBar'
import {
  SendAssetHeader,
  SendFieldLabel,
  SendFormActions
} from '../../components/transaction/SendInputCards'
import { TransactionNotice } from '../../components/transaction/TransactionNotice'
import { useNavigate } from '../../provider/Router'

/** Pays the address and amount a page shows. The user checks them here, then picks the ZEC. */
export function PagePayment() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [view, setView] = useState<PagePaymentView | null>(null)
  const [loading, setLoading] = useState(true)
  const [recipient, setRecipient] = useState('')
  const [amount, setAmount] = useState('')
  const [asset, setAsset] = useState<PagePaymentAsset | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [paying, setPaying] = useState(false)
  const [error, setError] = useState('')

  const read = useCallback(async () => {
    setLoading(true)
    setError('')
    const next = await readPagePayment().catch(() => null)
    setView(next)
    setRecipient(next?.found?.recipient ?? '')
    setAmount(next?.found?.amount ?? '')
    setAsset(next?.found?.asset ?? null)
    setLoading(false)
  }, [])
  useEffect(() => void read(), [read])

  const address = recipient.trim()
  const validAddress = /^0x[0-9a-fA-F]{40}$/.test(address)
  const otherAddress = !!view?.found && address.toLowerCase() !== view.found.recipient.toLowerCase()
  const amountRaw = asset && pagePaymentAmountRaw(amount, asset)
  const pay = async () => {
    if (!view || !asset || !amountRaw) return
    setPaying(true)
    setError('')
    try {
      const sent = await payPageWithZec({
        origin: view.origin,
        chainId: asset.chainId,
        tokenContract: asset.tokenContract,
        recipient: address,
        amountRaw
      })
      if (!sent) return
      // In the side panel, the progress of the payment has taken this page's place.
      if (isExtensionPromptOpen()) returnHomeAfterPrompt()
      else navigate('/')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('dapp.payPageFailed'))
    } finally {
      setPaying(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t('dapp.payPage')}
        showBack
        onBack={() => navigate('/')}
        action={{
          ariaLabel: t('dapp.payPageRead'),
          icon: (
            <Icon
              icon="lucide:refresh-cw"
              width={18}
              height={18}
              className={loading ? 'animate-spin' : ''}
            />
          ),
          onClick: () => void read()
        }}
      />
      <div className="page-content min-h-0 space-y-5 !px-4 pt-3">
        <section className="flex items-center gap-3 rounded-2xl bg-card/70 p-3">
          <SiteIcon src={view?.favicon ?? ''} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base leading-5 font-medium">{view?.host}</p>
            <p role="status" className="text-xs leading-4 text-muted">
              {t(
                loading
                  ? 'dapp.payPageReading'
                  : view?.found
                    ? 'dapp.payPageFound'
                    : 'dapp.payPageNotFound'
              )}
            </p>
          </div>
        </section>
        <div className="space-y-2">
          <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
            <SendFieldLabel>{t('dapp.payPageAddress')}</SendFieldLabel>
            <NetworkSelectorTrigger
              name={asset?.chainName ?? t('common.selectNetwork')}
              icon={asset?.iconChain}
              disabled={!view}
              ariaLabel={t('dapp.payPageCurrency')}
              onSelect={() => setSelecting(true)}
            />
          </div>
          <textarea
            rows={2}
            value={recipient}
            onChange={event => setRecipient(event.target.value)}
            aria-label={t('dapp.payPageAddress')}
            aria-invalid={address !== '' && !validAddress}
            placeholder="0x…"
            spellCheck={false}
            className="block w-full resize-none rounded-[10px] border border-white/10 bg-wallet-surface px-4 py-3 font-mono text-sm leading-5 break-all text-foreground outline-none placeholder:text-muted/45 focus:border-white/35 aria-invalid:border-destructive"
          />
          {otherAddress && (
            <TransactionNotice
              presentation="field"
              tone="warning"
              role="alert"
              message={t('dapp.payPageOtherAddress')}
            />
          )}
        </div>
        <div className="space-y-2">
          <SendFieldLabel>{t('dapp.payPageAmount')}</SendFieldLabel>
          <div className="mt-2 flex min-h-14 items-center gap-2 rounded-[10px] border border-white/10 bg-wallet-surface pr-2 pl-4 focus-within:border-white/35">
            <input
              value={amount}
              onChange={event => setAmount(event.target.value)}
              aria-label={t('dapp.payPageAmount')}
              aria-invalid={asset !== null && amount !== '' && !amountRaw}
              inputMode="decimal"
              placeholder="0"
              className="h-12 min-w-0 flex-1 bg-transparent text-xl font-medium tabular-nums text-foreground outline-none placeholder:text-muted/45 aria-invalid:text-danger"
            />
            {asset ? (
              <SendAssetHeader
                assetId={asset.assetId}
                symbol={asset.symbol}
                icon={asset.iconUrl}
                blockchain={asset.iconChain}
                networkName={asset.chainName}
                ariaLabel={t('dapp.payPageCurrency')}
                onSelectAsset={() => setSelecting(true)}
              />
            ) : (
              <NetworkSelectorTrigger
                name={t('dapp.payPageChoose')}
                className="pr-2 text-sm font-medium"
                disabled={!view}
                ariaLabel={t('dapp.payPageCurrency')}
                onSelect={() => setSelecting(true)}
              />
            )}
          </div>
          <p className="px-1 text-xs leading-4 text-muted">{t('dapp.payPageNetworkNote')}</p>
        </div>
        {error && <TransactionNotice message={error} />}
      </div>
      <div className="page-footer">
        <SendFormActions
          onContinue={() => void pay()}
          disabled={loading || paying || !validAddress || !amountRaw}
          loading={paying}
        />
      </div>
      <ChainSelector
        open={selecting}
        onOpenChange={setSelecting}
        title={t('dapp.payPageCurrency')}
        options={(view?.assets ?? []).map(item => ({
          id: item.assetId,
          name: `${item.symbol} · ${item.chainName}`,
          icon: item.iconChain
        }))}
        selectedId={asset?.assetId}
        onSelect={id => {
          setAsset(view?.assets.find(item => item.assetId === id) ?? null)
          setSelecting(false)
        }}
      />
    </div>
  )
}
