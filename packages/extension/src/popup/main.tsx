import '@/lib/buffer-polyfill'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { addCollection } from '@iconify/react'
import walletUiIcons from './lib/wallet-ui-icons.json'
import walletPrivateIcon from './lib/wallet-private-icon.json'
import walletDesignIcons from './lib/wallet-design-icons.json'
import './index.css'
import { initializeRuntimeNetwork } from '@/lib/runtime-network'
import { WalletStartupNotice } from './components/shell/WalletStartupNotice'

// Navigation and action icons must remain available without the Iconify API.
addCollection(walletUiIcons)
addCollection(walletPrivateIcon)
addCollection(walletDesignIcons)

if (new URLSearchParams(window.location.search).get('surface') === 'side-panel') {
  document.documentElement.dataset.surface = 'side-panel'
}

const root = ReactDOM.createRoot(document.getElementById('root')!)

async function bootstrap(): Promise<void> {
  try {
    await initializeRuntimeNetwork().catch(() => initializeRuntimeNetwork())
    const { default: App } = await import('./App')
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    )
  } catch (error) {
    console.error('[Popup] Wallet startup failed:', error)
    root.render(<WalletStartupNotice onRetry={retry} retrying={false} />)
  }
}

function retry(): void {
  root.render(<WalletStartupNotice onRetry={retry} retrying />)
  void bootstrap()
}

void bootstrap()
