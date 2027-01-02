import { evmState } from '../chains/evm/runtime-state'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import { isExternalActivityReceipt } from '@/core/activity/activity-notification'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry,
  getZcashChainId
} from '@/core/chains/registry'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { syncJobStore } from '@/infrastructure/persistence/sync-job-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { readActiveWalletScope } from '../account/active-scope'
import { backgroundState } from '../bootstrap/runtime-state'
import { walletStorageRepository } from '../bootstrap/context'
import { openWalletActivity } from '../surface/wallet-surface'
import { credentialSession } from '../wallet/credential-session'
import { ActivityNotifications } from './activity-notifications'

export function createActivityNotifications(): ActivityNotifications {
  const activityNotifications = new ActivityNotifications({
    openActivity: openWalletActivity,
    activeScope: readActiveWalletScope,
    hasUnlockSession: () =>
      backgroundState.walletLockCleanupPending
        ? Promise.resolve(false)
        : credentialSession.hasUnlockSession(),
    assetMetadata: assetId =>
      evmState.userAssetRecords.find(asset => asset.assetId === assetId)?.metadata ??
      evmState.detectedAssetRecords.find(asset => asset.assetId === assetId)?.metadata,
    readActivity: async (refresh, scope) => {
      if (!refresh)
        return backgroundState.activityCoordinator.readActive({
          accountMode: 'all',
          includeSupplemental: false
        })
      await rehydrateWalletStore()
      const { network, keyDomainId, accountId } = scope
      const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
      const snapshot = await readActiveStorageV2Snapshot(walletStorageRepository)
      const storedChains = (snapshot?.chainAccounts ?? [])
        .filter(
          chain => chain.scope.keyDomainId === keyDomainId && chain.scope.accountId === accountId
        )
        .map(chain => chain.scope.chainId)
      const customEvm = resolveEvmNetworkCatalog(network, getActiveChainEndpointSettings()).filter(
        chain => chain.source === 'custom'
      )
      const chainIds = createBuildFeatureGatedChainRegistry(
        createInitialProductChainRegistry(network, customEvm)
      )
        .list()
        .filter(chain => {
          if (account && !isAccountChainEnabled(account, network, chain.family, chain.id))
            return false
          return (
            storedChains.includes(chain.id) ||
            (chain.family === 'evm' && storedChains.some(id => id.startsWith('eip155:'))) ||
            (chain.family === 'zcash' && Boolean(account))
          )
        })
        .map(chain => chain.id)
      const zcashChainId = getZcashChainId(network)
      if (account && chainIds.some(chainId => chainId === zcashChainId)) {
        const syncJob = await syncJobStore.get(keyDomainId, network).catch(() => null)
        if (syncJob?.status === 'completed') {
          activityNotifications.historyRead(scope, zcashChainId, 'shield')
        }
      }
      const activity = await backgroundState.activityCoordinator.readActive({
        accountMode: 'all',
        chainIds
      })
      if (!activity) return null
      const enabled = new Set(chainIds)
      return {
        ...activity,
        items: activity.items.filter(
          item =>
            !isExternalActivityReceipt(item) ||
            item.segments.some(
              segment => segment.target.kind === 'onchain' && enabled.has(segment.target.chainId)
            )
        )
      }
    }
  })
  return activityNotifications
}
