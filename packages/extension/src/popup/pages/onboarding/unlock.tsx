import { readNearImportAccountPage } from '@/infrastructure/chains/near/account-choice-session'
import { useCallback } from 'react'
import { PageHeader } from '../../components/common/PageHeader'
import { UnlockForm } from '../../components/auth/UnlockForm'
import { useNavigate, useLocation } from '../../provider/Router'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { NEAR_NAMED_ACCOUNT_PATH } from '@/core/chains/near/mnemonic-create'
import { namedAccountRecoveryPath } from '@/popup/pages/near/near-named-account-view'
import { readRecoverableNamedAccount } from '@/services/chains/near/near-named-account-client'
import { finishExtensionPrompt } from '@/popup/surface/extension-prompt-surface'
import type { UnlockTiming } from '@/services/wallet/unlock-timing'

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
  const resumeWallet = useCallback(
    (timing?: UnlockTiming) => {
      void (async () => {
        const recovery = await readRecoverableNamedAccount()
        const recovered = namedAccountRecoveryPath(recovery, redirect)
        if (recovered) {
          timing?.mark('redirect-recovery')
          replace(recovered)
          return
        }
        if ((await readNearImportAccountPage()) !== null) {
          timing?.mark('redirect-import')
          replace(NEAR_NAMED_ACCOUNT_PATH)
          return
        }
        if (targetUrl.split('?')[0] === '/') timing?.navigateHome()
        else timing?.mark('redirect')
        replace(targetUrl)
      })()
    },
    [redirect, replace, targetUrl]
  )

  const handleUnlockSuccess = async (timing: UnlockTiming) => {
    await SecureStorage.saveLastActivityTime()
    timing?.mark('page-activity')

    // For dApp unlock windows, close after sending success message
    if (fromDapp) {
      try {
        await chrome.runtime.sendMessage({ type: 'UNLOCK_SUCCESS' })
      } catch (error) {
        console.warn('[Unlock] Failed to send message:', error)
      }
      // Close the unlock window, dApp will retry its request
      timing?.mark('close-prompt')
      finishExtensionPrompt()
      return
    }

    resumeWallet(timing)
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
