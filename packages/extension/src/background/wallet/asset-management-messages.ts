import { getBundledInitialProductAssetDefinitions, parseAssetId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { isPortfolioTokenVisible } from '@/core/portfolio'
import { credentialSession } from './credentials/credential-session'
import { type UserEvmAssetRecord } from '@/core/chains/user-assets'
import { lookupTokenContractIcon } from '@/services/clients/coingecko/token-contract-icon'
import type { MessageHandlers } from '../message-dispatch'
import type { BalanceStore } from '@/store/balance/background'
import type { AssetPriceStore } from '@/store/price/background'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import type { createBackgroundPortfolioRuntime } from './background-portfolio-runtime'

type Dependencies = Pick<
  ReturnType<typeof createBackgroundPortfolioRuntime>,
  'readTokenDisplayPolicy' | 'refreshAssetPrices'
> & {
  assetPriceStore: Promise<AssetPriceStore>
  balanceStore: Pick<BalanceStore, 'readCachedActive'>
  getIntentsProtocolAssetIds: () => readonly string[]
  multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    | 'userEvmAssetCoordinator'
    | 'detectedEvmAssetCoordinator'
    | 'tokenVisibility'
    | 'userEvmAssetRecords'
    | 'detectedEvmAssetRecords'
  >
  refreshMultichainRuntimeForUserAssets: (
    cancelAwaitingApprovals?: boolean,
    chainIds?: readonly string[]
  ) => Promise<void>
  runtimeNetworkReady: Promise<unknown>
}

export function createWalletAssetHandlers({
  assetPriceStore,
  balanceStore,
  getIntentsProtocolAssetIds,
  multichainRuntime,
  readTokenDisplayPolicy,
  refreshAssetPrices,
  refreshMultichainRuntimeForUserAssets,
  runtimeNetworkReady
}: Dependencies) {
  return {
    GET_USER_EVM_ASSETS(_message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse({ error: 'User EVM Tokens are unavailable' })
        return true
      }
      void multichainRuntime.userEvmAssetCoordinator
        .list()
        .then(result => sendResponse({ result }))
        .catch(() => sendResponse({ error: 'User EVM Tokens could not be loaded' }))
      return true
    },
    GET_MANAGED_TOKEN_ASSETS(_message, _sender, sendResponse) {
      if (
        !multichainRuntime.userEvmAssetCoordinator ||
        !multichainRuntime.detectedEvmAssetCoordinator ||
        !multichainRuntime.tokenVisibility
      ) {
        sendResponse({ error: 'Managed Tokens are unavailable' })
        return true
      }
      void (async () => {
        const policy = await readTokenDisplayPolicy()
        const model = await balanceStore.readCachedActive()
        const held = new Set<string>(
          model?.assets.flatMap(row => (BigInt(row.balance.totalRaw) > 0n ? [row.asset.id] : [])) ??
            []
        )
        for (const row of model?.confidential?.assets ?? []) {
          if (row.assetId && BigInt(row.availableRaw) > 0n) held.add(row.assetId)
        }
        const ids = new Set([
          ...policy.hiddenAssetIds,
          ...multichainRuntime.userEvmAssetRecords.map(record => record.assetId),
          ...multichainRuntime.detectedEvmAssetRecords.map(record => record.assetId),
          ...getIntentsProtocolAssetIds(),
          ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
            .filter(asset => asset.kind === 'token')
            .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
        ])
        const hiddenAssetIds = [...ids].filter(
          id => !isPortfolioTokenVisible(id, held.has(id), policy)
        )
        sendResponse({
          result: {
            userAssets: multichainRuntime.userEvmAssetRecords,
            detectedAssets: multichainRuntime.detectedEvmAssetRecords.filter(
              record =>
                policy.allowedAssetIds.has(record.assetId) ||
                policy.visibleAssetIds.has(record.assetId)
            ),
            hiddenAssetIds,
            protocolAssetIds: getIntentsProtocolAssetIds()
          }
        })
      })().catch(() => sendResponse({ error: 'Managed Tokens could not be loaded' }))
      return true
    },
    INSPECT_USER_EVM_ASSET(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse({ error: 'User EVM Tokens are unavailable' })
        return true
      }
      void multichainRuntime.userEvmAssetCoordinator
        .inspect({ chainId: message.chainId, contractAddress: message.contractAddress })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token contract could not be verified'
          })
        )
      return true
    },
    ADD_USER_EVM_ASSET(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse({ error: 'User EVM Tokens are unavailable' })
        return true
      }
      const coordinator = multichainRuntime.userEvmAssetCoordinator
      void credentialSession
        .hasUnlockSession()
        .then(async unlocked => {
          if (!unlocked) throw new Error('Unlock the wallet before adding a Token')
          const result = await coordinator.add(message.candidate)
          await multichainRuntime.tokenVisibility?.setHidden(result.assetId, false)
          await refreshMultichainRuntimeForUserAssets(true, [result.chainId])
          void refreshAssetPrices(result.assetId).catch(() => {})
          return result
        })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token could not be added'
          })
        )
      return true
    },
    ENABLE_INTENTS_EVM_ASSETS(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator || !multichainRuntime.tokenVisibility) {
        sendResponse({ error: 'EVM Tokens are unavailable' })
        return true
      }
      if (
        !Array.isArray(message.assets) ||
        message.assets.length === 0 ||
        message.assets.length > 64
      ) {
        sendResponse({ error: 'Invalid Intents EVM Token list' })
        return true
      }
      let inputs: Array<{
        chainId: string
        contractAddress: string
        expectedDecimals: number
        iconUrl?: string
      }>
      try {
        inputs = message.assets.map((value: unknown) => {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            throw new Error('Invalid Intents EVM Token')
          }
          const record = value as Record<string, unknown>
          if (
            typeof record.chainId !== 'string' ||
            typeof record.contractAddress !== 'string' ||
            !Number.isSafeInteger(record.expectedDecimals) ||
            (record.expectedDecimals as number) < 0 ||
            (record.expectedDecimals as number) > 255 ||
            (record.iconUrl !== undefined && typeof record.iconUrl !== 'string')
          ) {
            throw new Error('Invalid Intents EVM Token')
          }
          return {
            chainId: record.chainId,
            contractAddress: record.contractAddress,
            expectedDecimals: record.expectedDecimals as number,
            ...(record.iconUrl === undefined ? {} : { iconUrl: record.iconUrl })
          }
        })
      } catch {
        sendResponse({ error: 'Invalid Intents EVM Token list' })
        return true
      }
      const coordinator = multichainRuntime.userEvmAssetCoordinator
      const visibility = multichainRuntime.tokenVisibility
      void credentialSession
        .hasUnlockSession()
        .then(async unlocked => {
          if (!unlocked) throw new Error('Unlock the wallet before changing Token visibility')
          const existingSources = new Map(
            multichainRuntime.userEvmAssetRecords.map(
              asset => [asset.assetId, asset.source] as const
            )
          )
          const enabled: UserEvmAssetRecord[] = []
          const errors: string[] = []
          for (const input of inputs) {
            try {
              const record = await coordinator.ensure(input)
              if (message.show) await visibility.setHidden(record.assetId, false)
              enabled.push(record)
            } catch (error) {
              errors.push(error instanceof Error ? error.message : 'Token could not be enabled')
            }
          }
          if (enabled.some(asset => existingSources.get(asset.assetId) !== asset.source)) {
            await refreshMultichainRuntimeForUserAssets(false, [
              ...new Set(enabled.map(asset => asset.chainId))
            ])
          }
          if (enabled.length === 0) {
            throw new Error(errors[0] || 'Tokens could not be enabled')
          }
          return { assets: enabled, failed: errors.length }
        })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Tokens could not be enabled'
          })
        )
      return true
    },
    REMOVE_USER_EVM_ASSET(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse({ error: 'User EVM Tokens are unavailable' })
        return true
      }
      const coordinator = multichainRuntime.userEvmAssetCoordinator
      void credentialSession
        .hasUnlockSession()
        .then(async unlocked => {
          if (!unlocked) throw new Error('Unlock the wallet before removing a Token')
          const chainId = parseAssetId(message.assetId).chainId
          const removed = await coordinator.remove(message.assetId)
          if (!removed) throw new Error('The Token is not in the user asset list')
          await refreshMultichainRuntimeForUserAssets(true, [chainId])
          return { removed: true as const }
        })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token could not be removed'
          })
        )
      return true
    },
    SET_TOKEN_HIDDEN(message, _sender, sendResponse) {
      if (!multichainRuntime.tokenVisibility) {
        sendResponse({ error: 'Token visibility is unavailable' })
        return true
      }
      const visibility = multichainRuntime.tokenVisibility
      void credentialSession
        .hasUnlockSession()
        .then(async unlocked => {
          if (!unlocked) throw new Error('Unlock the wallet before changing Token visibility')
          await visibility.setHidden(message.assetId, message.hidden)
          return { hidden: message.hidden as boolean }
        })
        .then(result => sendResponse({ result }))
        .catch(error =>
          sendResponse({
            error:
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token visibility could not be changed'
          })
        )
      return true
    },
    GET_TOKEN_CONTRACT_ICON(message, _sender, sendResponse) {
      void lookupTokenContractIcon(message.identity as string, () => true).then(
        result => sendResponse({ result }),
        () => sendResponse({ result: null })
      )
      return true
    },
    REFRESH_ASSET_PRICES(message, _sender, sendResponse) {
      void runtimeNetworkReady
        .then(async network => {
          if (message.network !== network) return null
          const assetId =
            typeof message.assetId === 'string' ? parseAssetId(message.assetId).id : undefined
          if (typeof message.swapTokenDecimals === 'number') {
            return assetId
              ? (await assetPriceStore).refreshSwapPrice(assetId, message.swapTokenDecimals)
              : null
          }
          return refreshAssetPrices(assetId)
        })
        .then(result => sendResponse({ result }))
        .catch(() => sendResponse({ result: null }))
      return true
    },
    GET_ASSET_MARKET_HISTORY(message, _sender, sendResponse) {
      void assetPriceStore
        .then(store => store.getMarketHistory(message.assetId, message.range, message.action))
        .then(sendResponse)
        .catch(() => sendResponse({ error: 'Asset market history unavailable' }))
      return true
    }
  } satisfies MessageHandlers
}
