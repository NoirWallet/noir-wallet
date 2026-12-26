import { MultichainActivityDetail } from '../../../components/transaction/MultichainActivityDetail'
import { useSpeedUp } from '../../../hooks/useSpeedUp'
import { openModal } from '../../../provider/ModalManager'
import { useLocation, useNavigate } from '../../../provider/Router'
import type { ActivityItem } from '@/core/activity'
import { buildHomeReceivePath, buildHomeSendPath, buildHomeSwapPath } from '../utils/actions'
import type { useIncognito } from './use-incognito'
import type { usePortfolio } from './use-portfolio'
import type { useRouteSync } from './use-route-sync'
import type { useScope } from './use-scope'

export function useActions({
  scope,
  route,
  incognito,
  portfolio
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly route: ReturnType<typeof useRouteSync>
  readonly incognito: ReturnType<typeof useIncognito>
  readonly portfolio: ReturnType<typeof usePortfolio>
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const { requestSpeedUp, speedUpSheet } = useSpeedUp()
  const {
    effectiveAccount,
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    storageV2Account,
    homeActions
  } = scope
  const { isShieldView, assetDomain } = incognito
  const {
    shieldSendProviders,
    canSwapShield,
    canSwapNativeZec,
    shieldReceiveProviders,
    multichainPortfolio,
    network
  } = portfolio

  const openSend = () => {
    const originPath = `${location.pathname}${location.search}`
    const sendPath = buildHomeSendPath({
      isShieldView,
      sendFromNativeShield: homeActions.sendFromNativeShield,
      shieldSendProviders,
      account: effectiveAccount,
      originPath
    })
    navigate.navigate(sendPath, {
      state: {
        walletId: effectiveWalletId,
        accountId: effectiveAccountId,
        sendOriginHistory: {
          originPath,
          network: currentNetwork,
          walletId: effectiveWalletId,
          accountId: effectiveAccountId,
          entryKey: location.key
        }
      }
    })
  }

  const openSwap = () => {
    const account =
      effectiveWalletId && effectiveAccountId
        ? { walletId: effectiveWalletId, accountId: effectiveAccountId }
        : null
    navigate.navigate(
      buildHomeSwapPath({
        isShieldView,
        canSwapShield,
        canSwapNativeZec,
        account,
        effectiveWalletId,
        effectiveAccountId,
        assetDomain
      })
    )
  }

  const openReceive = () => {
    navigate.navigate(
      buildHomeReceivePath({
        isShieldView,
        account: effectiveAccount,
        shieldReceiveProviders
      })
    )
  }

  const handleMultichainActivityClick = async (item: ActivityItem) => {
    route.setFocusTransactionId(null)
    await openModal({
      showCloseButton: true,
      body: (resolve: (value: unknown) => void, close: () => void) => (
        <MultichainActivityDetail
          item={item}
          network={network}
          portfolio={multichainPortfolio}
          accountNetworks={storageV2Account?.networks}
          perspective={{ viewedDomain: assetDomain }}
          onSpeedUp={requestSpeedUp}
          onClose={() => {
            close()
            resolve(undefined)
          }}
          onContinueSwap={transactionId =>
            navigate.navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
          }
        />
      )
    })
  }

  // Tasks open on the workbench; one it cannot show opens in the wallet.
  const openTaskWorkbench = (url: string | null) => {
    if (url === null) navigate.navigate('/task-wallets')
    else void chrome.tabs.create({ url })
  }

  return {
    speedUpSheet,
    openSend,
    openSwap,
    openReceive,
    handleMultichainActivityClick,
    openTaskWorkbench
  }
}
