import { useTranslation } from '@/i18n'
import { resolveDAppFooterPalette } from '@/popup/services/dapp-connection-presentation'
import type { ActiveWebPage } from '@/popup/hooks/useActiveWebPage'

export function SiteIcon({ src }: { readonly src: string }) {
  return (
    <img
      src={src || 'icons/icon128.png'}
      alt=""
      crossOrigin="anonymous"
      className="size-9 shrink-0 rounded-lg bg-muted/20"
      onError={event => {
        event.currentTarget.src = 'icons/icon128.png'
      }}
    />
  )
}

export function PagePaymentBar({
  page,
  darkPalette,
  onPay
}: {
  readonly page: ActiveWebPage
  readonly darkPalette: boolean
  readonly onPay: () => void
}) {
  const { t } = useTranslation()
  return (
    <footer
      aria-label={t('dapp.payPage')}
      data-wallet-palette={resolveDAppFooterPalette(darkPalette, null)}
      className="dapp-connection-bar relative z-10 flex h-[66px] shrink-0 items-center gap-[9px] px-4 text-foreground"
    >
      <SiteIcon src={page.favicon} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-base leading-5 font-medium">{page.host}</div>
        <div className="truncate text-xs text-muted">{t('dapp.payPageHint')}</div>
      </div>
      <button
        type="button"
        aria-label={t('dapp.payPageWithZec')}
        onClick={onPay}
        className="wallet-interactive h-8 shrink-0 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        {t('dapp.payWithZec')}
      </button>
    </footer>
  )
}
