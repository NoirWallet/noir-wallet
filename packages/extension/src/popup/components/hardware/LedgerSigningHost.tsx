import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import {
  failLedgerWalletHostMount,
  getLedgerWalletSession,
  ledgerWalletSessionArmed,
  markLedgerWalletHostMounted,
  rememberLedgerInlineRequest,
  subscribeLedgerWalletSession,
  unmarkLedgerWalletHostMounted
} from '@/services/hardware/ledger-wallet-session'
import { canHostLedgerWalletSigning } from '@/services/confidential/shield-hardware-tab'

const LedgerSigningHostRuntime = lazy(() =>
  import('./LedgerSigningHostRuntime').then(module => ({
    default: module.LedgerSigningHostRuntime
  }))
)

function isLedgerAccount(
  account: ReturnType<typeof useActiveAccountNetworks>['activeAccount']
): boolean {
  return (
    account?.walletSource.kind === 'hardware' && account.walletSource.hardware.vendor === 'ledger'
  )
}

export function LedgerSigningHost() {
  const { activeAccount } = useActiveAccountNetworks()
  const ledger = isLedgerAccount(activeAccount)
  const canHost = canHostLedgerWalletSigning()
  const [active, setActive] = useState(
    () => ledgerWalletSessionArmed() || getLedgerWalletSession().open
  )
  const lastLedgerWalletId = useRef<string | null>(null)
  if (ledger && activeAccount) lastLedgerWalletId.current = activeAccount.walletId
  const hostWalletId = activeAccount?.walletId ?? lastLedgerWalletId.current
  const hosting = canHost && Boolean(hostWalletId) && (ledger || active)

  useEffect(() => {
    if (!hosting) return
    let cancelled = false
    void chrome.runtime
      .sendMessage({ type: 'REGISTER_LEDGER_WALLET_HOST' })
      .then(response => {
        if (cancelled) return
        if (
          !response ||
          typeof response !== 'object' ||
          typeof Reflect.get(response, 'error') === 'string'
        ) {
          failLedgerWalletHostMount()
          return
        }
        markLedgerWalletHostMounted()
      })
      .catch(() => {
        if (!cancelled) failLedgerWalletHostMount()
      })
    return () => {
      cancelled = true
      unmarkLedgerWalletHostMounted()
      void chrome.runtime.sendMessage({ type: 'UNREGISTER_LEDGER_WALLET_HOST' }).catch(() => {})
    }
  }, [canHost, hosting])

  useEffect(() => {
    const sync = () => {
      setActive(ledgerWalletSessionArmed() || getLedgerWalletSession().open)
    }
    const unsubscribe = subscribeLedgerWalletSession(sync)
    const listener = (message: unknown) => {
      if (!message || typeof message !== 'object') return
      const type = Reflect.get(message, 'type')
      if (type === 'LEDGER_INLINE_SIGNING' || type === 'LEDGER_INLINE_INCOGNITO') {
        rememberLedgerInlineRequest(message)
        setActive(true)
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    sync()
    return () => {
      unsubscribe()
      chrome.runtime.onMessage.removeListener(listener)
    }
  }, [])

  if (!hosting || !active || !hostWalletId) return null
  return (
    <Suspense fallback={null}>
      <LedgerSigningHostRuntime walletId={hostWalletId} />
    </Suspense>
  )
}
