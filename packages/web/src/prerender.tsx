import { renderToStaticMarkup } from 'react-dom/server'
import { WalletPage } from './home/WalletPage'
import { HOME, PRIVACY_WALLET, ZCASH_WALLET, noscriptHtml, type SeoPage } from './seo'

export function renderPage(page: SeoPage): string {
  return [HOME, ZCASH_WALLET, PRIVACY_WALLET].some(entry => entry.path === page.path)
    ? renderToStaticMarkup(<WalletPage path={page.path} />)
    : noscriptHtml(page)
}
