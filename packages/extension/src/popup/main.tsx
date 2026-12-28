import '@/lib/buffer-polyfill'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { addCollection } from '@iconify/react'
import walletUiIcons from './assets/wallet-ui-icons.json'
import walletPrivateIcon from './assets/wallet-private-icon.json'
import walletDesignIcons from './assets/wallet-design-icons.json'
import './index.css'
import { initializeRuntimeNetwork } from '@/infrastructure/chains/runtime-network'
import { WalletStartupRetry } from './components/ui/wallet-initializing'
import { LocaleProvider } from '@/i18n'
import { getBrowserWalletLocale, readLocalePreference } from '@/i18n/locale'

// Navigation and action icons must remain available without the Iconify API.
addCollection(walletUiIcons)
addCollection(walletPrivateIcon)
addCollection(walletDesignIcons)

if (new URLSearchParams(window.location.search).get('surface') === 'side-panel') {
  document.documentElement.dataset.surface = 'side-panel'
}

async function loadApp() {
  await initializeRuntimeNetwork()
  return (await import('./app')).default
}

async function bootstrap() {
  const [initialPreference, App] = await Promise.all([
    readLocalePreference().catch(() => 'browser' as const),
    loadApp().catch(error => {
      console.error('[Popup] Initialization failed:', error)
      return WalletStartupRetry
    })
  ])
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <LocaleProvider
        initialPreference={initialPreference}
        browserLocale={getBrowserWalletLocale()}
      >
        <App />
      </LocaleProvider>
    </React.StrictMode>
  )
}

void bootstrap()
