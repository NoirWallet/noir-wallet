import { backgroundState, runtimeNetworkReady } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import {
  readTokenDisplayPolicy,
  refreshAssetPrices,
  refreshIntentsProtocolAssets,
  refreshMultichainRuntimeForUserAssets
} from '../../bootstrap/multichain-runtime'
import { lookupTokenContractIcon } from '../../portfolio/token-contract-icon'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { credentialSession } from '../../wallet/credential-session'
import { parseAssetId } from '@/core/chains/registry'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { isPortfolioTokenVisible } from '@/core/portfolio'
import { mapEvmWalletRuntimeError } from '../../chains/evm/evm-wallet-runtime-error'
import type { UserEvmAssetRecord } from '@/core/chains/user-assets'
import { getBundledInitialProductAssetDefinitions } from '@/core/chains/registry'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGetUserEvmAssets: RuntimeHandler = (_message, _sender, sendResponse) => {
  if (!backgroundState.userEvmAssetCoordinator) {
    sendResponse({ error: 'User EVM Tokens are unavailable' })
    return true
  }
  void backgroundState.userEvmAssetCoordinator
    .list()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'User EVM Tokens could not be loaded' }))
  return true
}

const handleGetManagedTokenAssets: RuntimeHandler = (_message, _sender, sendResponse) => {
  if (
    !backgroundState.userEvmAssetCoordinator ||
    !backgroundState.detectedEvmAssetCoordinator ||
    !backgroundState.tokenVisibility
  ) {
    sendResponse({ error: 'Managed Tokens are unavailable' })
    return true
  }
  void (async () => {
    const policy = await readTokenDisplayPolicy()
    const model = await backgroundServices.balanceStore.readCachedActive()
    const held = new Set<string>(
      model?.assets.flatMap(row => (BigInt(row.balance.totalRaw) > 0n ? [row.asset.id] : [])) ?? []
    )
    for (const row of model?.confidential?.assets ?? []) {
      if (row.assetId && BigInt(row.availableRaw) > 0n) held.add(row.assetId)
    }
    const ids = new Set([
      ...policy.hiddenAssetIds,
      ...backgroundState.userEvmAssetRecords.map(record => record.assetId),
      ...backgroundState.detectedEvmAssetRecords.map(record => record.assetId),
      ...backgroundState.intentsProtocolAssetIds,
      ...getBundledInitialProductAssetDefinitions(DEFAULT_NETWORK)
        .filter(asset => asset.kind === 'token')
        .map(asset => `${asset.chainId}/${asset.namespace}:${asset.reference}`)
    ])
    const hiddenAssetIds = [...ids].filter(id => !isPortfolioTokenVisible(id, held.has(id), policy))
    sendResponse({
      result: {
        userAssets: backgroundState.userEvmAssetRecords,
        detectedAssets: backgroundState.detectedEvmAssetRecords.filter(
          record =>
            policy.allowedAssetIds.has(record.assetId) || policy.visibleAssetIds.has(record.assetId)
        ),
        hiddenAssetIds,
        protocolAssetIds: backgroundState.intentsProtocolAssetIds,
        enabledAssetIds: [
          ...new Set(
            [...policy.visibleAssetIds, ...held].filter(
              id => id.startsWith('near:') && id.includes('/nep141:')
            )
          )
        ]
      }
    })
  })().catch(() => sendResponse({ error: 'Managed Tokens could not be loaded' }))
  return true
}

const handleInspectUserEvmAsset: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.userEvmAssetCoordinator) {
    sendResponse({ error: 'User EVM Tokens are unavailable' })
    return true
  }
  void backgroundState.userEvmAssetCoordinator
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
}

const handleAddUserEvmAsset: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.userEvmAssetCoordinator) {
    sendResponse({ error: 'User EVM Tokens are unavailable' })
    return true
  }
  const coordinator = backgroundState.userEvmAssetCoordinator
  void credentialSession
    .hasUnlockSession()
    .then(async unlocked => {
      if (!unlocked) throw new Error('Unlock the wallet before adding a Token')
      const result = await coordinator.add(message.candidate)
      await backgroundState.tokenVisibility?.setHidden(result.assetId, false)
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
}

const handleEnableIntentsEvmAssets: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.userEvmAssetCoordinator || !backgroundState.tokenVisibility) {
    sendResponse({ error: 'EVM Tokens are unavailable' })
    return true
  }
  if (!Array.isArray(message.assets) || message.assets.length === 0 || message.assets.length > 64) {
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
  const coordinator = backgroundState.userEvmAssetCoordinator
  const visibility = backgroundState.tokenVisibility
  void credentialSession
    .hasUnlockSession()
    .then(async unlocked => {
      if (!unlocked) throw new Error('Unlock the wallet before changing Token visibility')
      const existingSources = new Map(
        backgroundState.userEvmAssetRecords.map(asset => [asset.assetId, asset.source] as const)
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
}

const handleRemoveUserEvmAsset: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.userEvmAssetCoordinator) {
    sendResponse({ error: 'User EVM Tokens are unavailable' })
    return true
  }
  const coordinator = backgroundState.userEvmAssetCoordinator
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
}

const handleSetTokenHidden: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.tokenVisibility) {
    sendResponse({ error: 'Token visibility is unavailable' })
    return true
  }
  const visibility = backgroundState.tokenVisibility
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
}

const handleGetEvmPortfolio: RuntimeHandler = (message, _sender, sendResponse) => {
  if (!backgroundState.evmPortfolioConformanceCoordinator) {
    sendResponse({ error: createEvmWalletRuntimeError('unavailable') })
    return true
  }
  const operation =
    message.action === 'read'
      ? backgroundState.evmPortfolioConformanceCoordinator.readCachedActive()
      : backgroundState.evmPortfolioConformanceCoordinator.refreshActive()
  void operation
    .then(result => sendResponse({ result }))
    .catch(error => {
      sendResponse({ error: mapEvmWalletRuntimeError(error) })
    })
  return true
}

const handleRefreshIntentsProtocolAssets: RuntimeHandler = (message, _sender, sendResponse) => {
  void refreshIntentsProtocolAssets(message.force === true)
    .then(() => sendResponse({ result: { refreshed: true } }))
    .catch(error =>
      sendResponse({
        error:
          error instanceof Error && error.message.length <= 256
            ? error.message
            : 'Intents Token catalog could not be refreshed'
      })
    )
  return true
}

const handleGetTokenContractIcon: RuntimeHandler = (message, _sender, sendResponse) => {
  void lookupTokenContractIcon(message.identity as string, () => true).then(
    result => sendResponse({ result }),
    () => sendResponse({ result: null })
  )
  return true
}

const handleRefreshActiveWallet: RuntimeHandler = (_message, _sender, sendResponse) => {
  void backgroundServices.multichainStartupReady
    .then(async () => {
      if (
        backgroundState.networkRestartRequired ||
        backgroundState.walletLockCleanupPending ||
        !(await credentialSession.hasUnlockSession())
      )
        return
      if (!backgroundState.intentsProtocolCatalogKey && backgroundServices.rheaSwapSessions)
        void refreshIntentsProtocolAssets().catch(() => {})
      await backgroundServices.activityNotifications.refreshReceipts()
    })
    .then(
      () => sendResponse({ success: true }),
      () => sendResponse({ success: false })
    )
  return true
}

const handleRefreshAssetPrices: RuntimeHandler = (message, _sender, sendResponse) => {
  void runtimeNetworkReady
    .then(async network => {
      if (message.network !== network) return null
      const assetId =
        typeof message.assetId === 'string' ? parseAssetId(message.assetId).id : undefined
      if (typeof message.swapTokenDecimals === 'number') {
        return assetId
          ? (await backgroundServices.assetPriceStore).refreshSwapPrice(
              assetId,
              message.swapTokenDecimals
            )
          : null
      }
      return refreshAssetPrices(assetId)
    })
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ result: null }))
  return true
}

const handleGetAssetMarketHistory: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundServices.assetPriceStore
    .then(store => store.getMarketHistory(message.assetId, message.range, message.action))
    .then(sendResponse)
    .catch(() => sendResponse({ error: 'Asset market history unavailable' }))
  return true
}

export const portfolioHandlers: RuntimeHandlerMap = {
  GET_USER_EVM_ASSETS: handleGetUserEvmAssets,
  GET_MANAGED_TOKEN_ASSETS: handleGetManagedTokenAssets,
  INSPECT_USER_EVM_ASSET: handleInspectUserEvmAsset,
  ADD_USER_EVM_ASSET: handleAddUserEvmAsset,
  ENABLE_INTENTS_EVM_ASSETS: handleEnableIntentsEvmAssets,
  REMOVE_USER_EVM_ASSET: handleRemoveUserEvmAsset,
  SET_TOKEN_HIDDEN: handleSetTokenHidden,
  GET_EVM_PORTFOLIO: handleGetEvmPortfolio,
  REFRESH_INTENTS_PROTOCOL_ASSETS: handleRefreshIntentsProtocolAssets,
  GET_TOKEN_CONTRACT_ICON: handleGetTokenContractIcon,
  REFRESH_ACTIVE_WALLET: handleRefreshActiveWallet,
  REFRESH_ASSET_PRICES: handleRefreshAssetPrices,
  GET_ASSET_MARKET_HISTORY: handleGetAssetMarketHistory
}
