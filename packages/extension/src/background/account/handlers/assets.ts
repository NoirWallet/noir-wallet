import { runtimeFailure } from '@/background/runtime/response'
import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { BalanceStore } from '@/store/balance/background'
import type { MessageHandler } from '@/background/message-dispatch'
import type { PortfolioMessageHandlerDeps } from '@/background/account/handlers/portfolio-support'

import { getBundledInitialProductAssetDefinitions, parseAssetId } from '@/core/chains/registry'
import { type UserEvmAssetRecord } from '@/core/chains/user-assets'
import { isPortfolioTokenVisible } from '@/core/portfolio'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { credentialSession } from '@/background/wallet/session/credential-session'

export function createAssets(deps: PortfolioMessageHandlerDeps) {
  const {
    balanceStore,
    getIntentsProtocolAssetIds,
    multichainRuntime,
    readTokenDisplayPolicy,
    refreshAssetPrices,
    refreshMultichainRuntimeForUserAssets
  } = deps
  const handleBalances: MessageHandler<Parameters<BalanceStore['route']>[0]> = (
    message,
    _sender,
    sendResponse
  ) => balanceStore.route(message, sendResponse)
  return {
    'account/assets||': handleBalances,
    'account/assets/managed||'(_message, _sender, sendResponse) {
      if (
        !multichainRuntime.userEvmAssetCoordinator ||
        !multichainRuntime.detectedEvmAssetCoordinator ||
        !multichainRuntime.tokenVisibility
      ) {
        sendResponse(runtimeFailure('Managed Tokens are unavailable'))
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
          userAssets: multichainRuntime.userEvmAssetRecords,
          detectedAssets: multichainRuntime.detectedEvmAssetRecords.filter(
            record =>
              policy.allowedAssetIds.has(record.assetId) ||
              policy.visibleAssetIds.has(record.assetId)
          ),
          hiddenAssetIds,
          protocolAssetIds: getIntentsProtocolAssetIds()
        })
      })().catch(() => sendResponse(runtimeFailure('Managed Tokens could not be loaded')))
      return true
    },
    'account/assets/inspect||'(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse(runtimeFailure('User EVM Tokens are unavailable'))
        return true
      }
      void multichainRuntime.userEvmAssetCoordinator
        .inspect({ chainId: message.chainId, contractAddress: message.contractAddress })
        .then(result => sendResponse(result))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token contract could not be verified'
            )
          )
        )
      return true
    },
    'account/assets/add||'(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse(runtimeFailure('User EVM Tokens are unavailable'))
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
        .then(result => sendResponse(result))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token could not be added'
            )
          )
        )
      return true
    },
    'account/assets/enable-intents||'(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator || !multichainRuntime.tokenVisibility) {
        sendResponse(runtimeFailure('EVM Tokens are unavailable'))
        return true
      }
      if (
        !Array.isArray(message.assets) ||
        message.assets.length === 0 ||
        message.assets.length > 64
      ) {
        sendResponse(runtimeFailure('Invalid Intents EVM Token list'))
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
        sendResponse(runtimeFailure('Invalid Intents EVM Token list'))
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
        .then(result => sendResponse(result))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Tokens could not be enabled'
            )
          )
        )
      return true
    },
    'account/assets/remove||'(message, _sender, sendResponse) {
      if (!multichainRuntime.userEvmAssetCoordinator) {
        sendResponse(runtimeFailure('User EVM Tokens are unavailable'))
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
        .then(result => sendResponse(result))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token could not be removed'
            )
          )
        )
      return true
    },
    'account/assets/hidden||'(message, _sender, sendResponse) {
      if (!multichainRuntime.tokenVisibility) {
        sendResponse(runtimeFailure('Token visibility is unavailable'))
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
        .then(result => sendResponse(result))
        .catch(error =>
          sendResponse(
            runtimeFailure(
              error instanceof Error && error.message.length <= 256
                ? error.message
                : 'Token visibility could not be changed'
            )
          )
        )
      return true
    }
  } satisfies Record<string, MessageHandler>
}

export const assetsRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/assets',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/assets||',
    parsed: true,
    keepPayloadAction: true
  },
  {
    type: 'account/assets/managed',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/assets/managed||',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'account/assets/inspect',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/assets/inspect||',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'account/assets/add',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/assets/add||',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'account/assets/enable-intents',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/assets/enable-intents||',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'account/assets/remove',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/assets/remove||',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'account/assets/hidden',
    auth: 'session',
    action: '',
    chain: '',
    handler: 'account/assets/hidden||',
    parsed: true,
    keepPayloadAction: false
  }
]
