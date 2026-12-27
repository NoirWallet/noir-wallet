import { useCallback } from 'react'
import type { ActivityItem } from '@/core/activity'
import { useNavigate } from '@/popup/provider/Router'
import { openModal } from '@/popup/provider/ModalManager'
import { MultichainActivityDetail } from '@/popup/components/transaction/MultichainActivityDetail'
import {
  buildShieldActionPath,
  type ShieldProviderAction
} from '@/services/shield/action-selection'
import { accountNetworksPath } from '@/lib/wallet-entry'
import {
  nearAccessKeysPath,
  type NearAccessKeyScope
} from '@/popup/pages/near/access-keys/access-key-screen'
import type { ShieldProviderDetailState } from './use-detail'
import type { ShieldProviderScope } from './use-scope'

export function useActions(scope: ShieldProviderScope, detail: ShieldProviderDetailState) {
  const { goBack, navigate } = useNavigate()
  const openAssetDetail = useCallback(
    (assetId: string, replace = false) => {
      const query = new URLSearchParams({ assetId, domain: 'shield', mode: scope.mode })
      navigate(`/asset-detail?${query}`, { replace })
    },
    [navigate, scope.mode]
  )
  const openAction = (action: ShieldProviderAction) => {
    if (!scope.provider || !scope.account || !detail.actions.includes(action)) return
    navigate(
      buildShieldActionPath(action, {
        provider: scope.provider,
        assetId: scope.requestedAssetId,
        account: scope.account,
        originPath: scope.sendOriginPath
      }),
      { state: action === 'send' ? scope.sendOriginState : undefined }
    )
  }
  const handleActivityClick = async (item: ActivityItem) => {
    await openModal({
      showCloseButton: true,
      body: (resolve: (value: unknown) => void, close: () => void) => (
        <MultichainActivityDetail
          item={item}
          network={scope.currentNetwork}
          portfolio={detail.model}
          accountNetworks={scope.activeAccount?.networks}
          perspective={{ viewedDomain: 'shield', shieldProvider: scope.provider }}
          onClose={() => {
            close()
            resolve(undefined)
          }}
          onContinueSwap={transactionId =>
            navigate(`/swap?resumeApproval=${encodeURIComponent(transactionId)}`)
          }
        />
      )
    })
  }
  const openManageKeys = (manageKeysScope: NearAccessKeyScope) => {
    navigate(nearAccessKeysPath(manageKeysScope))
  }
  const goUnavailableBack = () => {
    navigate('/?domain=shield&tab=providers', { replace: true })
  }
  const enableZcash = () => {
    if (!scope.currentWalletId || !scope.currentAccountId) return
    navigate(accountNetworksPath(scope.currentWalletId, scope.currentAccountId))
  }
  const refreshHardwareBalances = () => {
    void detail.refreshShieldBalances(true)
  }

  return {
    goBack,
    openAssetDetail,
    openAction,
    handleActivityClick,
    openManageKeys,
    goUnavailableBack,
    enableZcash,
    refreshHardwareBalances
  }
}

export type ShieldProviderActions = ReturnType<typeof useActions>
