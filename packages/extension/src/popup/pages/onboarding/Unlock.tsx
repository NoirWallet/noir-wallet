import { useCallback } from 'react'
import { PageHeader } from '../../components/common/PageHeader'
import { UnlockForm } from '../../components/auth/UnlockForm'
import { useNavigate, useLocation } from '../../provider/Router'
import { SecureStorage } from '@/core/wallet/secure-storage'
import { ANALYTICS_EVENTS, PAGE_IDS, sendAnalyticsEvent } from '@/lib/analytics'
import { readNearImportAccountPage } from '@/core/chains/near/mnemonic-import'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  namedAccountRecoveryPath,
  readRecoverableNamedAccount
} from '@/popup/pages/near/near-named-account-client'

export function Unlock() {
  const { replace } = useNavigate()
  const location = useLocation()

  // In-app navigation uses MemoryRouter and never updates the real URL
  // hash, so prefer the router location; fall back to the window hash for
  // windows opened directly on /unlock (e.g. dApp unlock popups)
  const routerParams = new URLSearchParams(location.search)
  const hashParams = new URLSearchParams(window.location.hash.split('?')[1] || '')
  const getParam = (key: string) => routerParams.get(key) ?? hashParams.get(key)

  const redirect = getParam('redirect') || '/'
  const requestId = getParam('requestId')
  const fromDapp = getParam('from') === 'dapp'
  const targetUrl = requestId
    ? `${redirect}${redirect.includes('?') ? '&' : '?'}requestId=${requestId}`
    : redirect
  const resumeWallet = useCallback(() => {
    void (async () => {
      const recovery = await readRecoverableNamedAccount()
      const recovered = namedAccountRecoveryPath(recovery, redirect)
      if (recovered) {
        replace(recovered)
        return
      }
      if ((await readNearImportAccountPage()) !== null) {
        replace(NEAR_NAMED_ACCOUNT_PATH)
        return
      }
      replace(targetUrl)
    })()
  }, [redirect, replace, targetUrl])

  const handleUnlockSuccess = async () => {
    await SecureStorage.saveLastActivityTime()
    sendAnalyticsEvent(ANALYTICS_EVENTS.WALLET_UNLOCKED, {
      pageId: PAGE_IDS.UNLOCK,
      extra: { from_dapp: fromDapp }
    })

    // For dApp unlock windows, close after sending success message
    if (fromDapp) {
      try {
        await chrome.runtime.sendMessage({ type: 'UNLOCK_SUCCESS' })
      } catch (error) {
        console.warn('[Unlock] Failed to send message:', error)
      }
      // Close the unlock window, dApp will retry its request
      window.close()
      return
    }

    resumeWallet()
  }

  return (
    <div className="page-container">
      <PageHeader />
      <UnlockForm
        showWalletIcon={true}
        showForgotPassword={true}
        onUnlockSuccess={handleUnlockSuccess}
        onSessionRestored={fromDapp ? undefined : resumeWallet}
      />
    </div>
  )
}
