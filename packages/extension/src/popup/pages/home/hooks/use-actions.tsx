import { MultichainActivityDetail } from '../../../components/transaction/MultichainActivityDetail'
import { useSpeedUp } from '../../../hooks/useSpeedUp'
import { openModal } from '../../../provider/ModalManager'
import { resolveConfidentialDetailAssetId } from '@/core/portfolio/near-confidential-holdings'
import {
  migrationEntryState,
  migrationPath
} from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import type { ActivityItem } from '@/core/activity'
import { buildHomeReceivePath, buildHomeSendPath, buildHomeSwapPath } from '../utils/actions'
import type { useIncognito } from './use-incognito'
import type { HomePortfolio } from './use-portfolio'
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
  readonly portfolio: Pick<HomePortfolio, 'assets' | 'availability'>
}) {
  const { navigate, location } = route
  const { requestSpeedUp, speedUpSheet } = useSpeedUp()
  const {
    effectiveAccount,
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    storageV2Account,
    homeActions
  } = scope
  const { isShieldView, assetDomain, walletMode } = incognito
  const { model } = portfolio.assets
  const { shieldSendProviders, canSwapShield, canSwapNativeZec, shieldReceiveProviders } =
    portfolio.availability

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

  const onSelectAsset = (assetId: string, fundingSource?: string) => {
    const query = new URLSearchParams({ assetId, domain: assetDomain, mode: walletMode })
    if (fundingSource) query.set('fundingSource', fundingSource)
    navigate.navigate(`/asset-detail?${query}`)
  }

  const onSelectConfidentialAsset = (tokenId: string) => {
    const assetId = resolveConfidentialDetailAssetId(model, tokenId)
    navigate.navigate(
      assetId
        ? `/asset-detail?assetId=${encodeURIComponent(assetId)}&domain=shield&mode=${walletMode}`
        : `/shield-provider?provider=near-confidential&assetId=${encodeURIComponent(tokenId)}`
    )
  }

  const handleMultichainActivityClick = async (item: ActivityItem) => {
    route.setFocusTransactionId(null)
    await openModal({
      showCloseButton: true,
      body: (resolve: (value: unknown) => void, close: () => void) => (
        <MultichainActivityDetail
          item={item}
          network={currentNetwork}
          portfolio={model}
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
    wallet: {
      onSend: openSend,
      onSwap: openSwap,
      onReceive: openReceive,
      onDeposit: () =>
        navigate.navigate('/transfer?intent=deposit&mode=private&from=public&to=private'),
      onWithdraw: () =>
        navigate.navigate('/transfer?intent=withdraw&mode=private&from=private&to=public'),
      onShield: () => navigate.navigate('/shield'),
      onUnshield: () => navigate.navigate('/unshield')
    },
    assets: {
      onSelectAsset,
      onSelectConfidentialAsset,
      onManageTokens: () => navigate.navigate('/manage-tokens'),
      onMoveZecToQuantumSafe: incognito.canMigrateZcash
        ? () =>
            navigate.navigate(migrationPath(incognito.migrationSource), {
              state: migrationEntryState(location)
            })
        : undefined
    },
    handleMultichainActivityClick,
    openTaskWorkbench
  }
}
