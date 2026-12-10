import {
  getContentScriptSenderOrigin,
  parseDAppRuntimeRequestMessage,
  isRuntimeRecord
} from '@/lib/runtime-message-security'
import { dappHandler } from './dapp-handler'
import { isExplicitMultichainConnectRequest } from './dapp-unlock-policy'
import { needsUnlock } from '../../lib/lock-utils'
import { credentialSession } from '../wallet/credentials/credential-session'
import { dappManager } from '@/core/dapp/dapp-manager'
import { getZcashChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { handleShieldDappChainRequest } from '@/services/shield/background'
import { type Caip25RuntimeMethod } from '@/core/dapp/caip25'
import { toCaip25ErrorShape } from './multichain-session-dapp-handler'
import { toEip1193ErrorShape } from '@/core/dapp/eip1193'
import { toBitcoinProviderErrorShape } from '@/core/dapp/bitcoin-provider'
import { toNativeTransferProviderErrorShape } from '@/core/dapp/native-transfer-provider'
import { toShieldProviderErrorShape } from '@/core/dapp/shield-provider'
import type { MessageHandlers } from '../message-dispatch'
import type {
  BitcoinFeatureRuntimePolicy,
  EvmFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'
import type { createBackgroundDappRuntime } from './background-dapp-runtime'
import type { BackgroundMultichainRuntime } from '../network/multichain-runtime'
import type { createWalletUnlockHandlers } from '../wallet/wallet-unlock'

type DappRuntime = ReturnType<typeof createBackgroundDappRuntime>
type Dependencies = Pick<DappRuntime, 'ensureDAppHandlerReady' | 'notifyEvmSiteChainChanged'> &
  Pick<ReturnType<typeof createWalletUnlockHandlers>, 'promptUnlock'> & {
    areNearOperationsEnabled: () => boolean
    areSolanaOperationsEnabled: () => boolean
    assertViewingKeyExportAvailable: (signal?: AbortSignal) => void
    bitcoinFeatureRuntimePolicy: BitcoinFeatureRuntimePolicy
    dispatchDAppChainRequest: ReturnType<DappRuntime['createChainRouter']>
    evmFeatureRuntimePolicy: EvmFeatureRuntimePolicy
    multichainRuntime: Pick<
      BackgroundMultichainRuntime,
      | 'ready'
      | 'accountNetworksCoordinator'
      | 'confidentialFundingCoordinator'
      | 'shieldService'
      | 'evmDAppOrigins'
      | 'multichainSessionDAppHandler'
    >
    multichainStartupReady: Promise<void>
    trustedStorageAccessReady: Promise<boolean>
  }

export function createDappRequestHandlers({
  areNearOperationsEnabled,
  areSolanaOperationsEnabled,
  assertViewingKeyExportAvailable,
  bitcoinFeatureRuntimePolicy,
  dispatchDAppChainRequest,
  ensureDAppHandlerReady,
  evmFeatureRuntimePolicy,
  multichainRuntime,
  multichainStartupReady,
  notifyEvmSiteChainChanged,
  promptUnlock,
  trustedStorageAccessReady
}: Dependencies) {
  return {
    DAPP_REQUEST(message, sender, sendResponse) {
      const candidateRequestId = message.requestId
      const requestId =
        typeof candidateRequestId === 'string' &&
        candidateRequestId.length > 0 &&
        candidateRequestId.length <= 128
          ? candidateRequestId
          : undefined
      const origin = getContentScriptSenderOrigin(sender, chrome.runtime.id)
      if (!origin) {
        sendResponse({
          ...(requestId ? { requestId } : {}),
          error: 'Unauthorized dApp request sender'
        })
        return true
      }

      let parsedMessage
      try {
        parsedMessage = parseDAppRuntimeRequestMessage(message)
      } catch {
        sendResponse({ ...(requestId ? { requestId } : {}), error: 'Invalid dApp request' })
        return true
      }

      const respond = (
        response:
          | { result: unknown }
          | { error: string | { readonly code: number; readonly message: string } }
      ) => {
        sendResponse({ requestId: parsedMessage.requestId, ...response })
      }

      let viewingKeySource: { signal: AbortSignal; dispose: () => void } | undefined
      if (parsedMessage.request.method === 'zcash_exportViewingKey') {
        const tabId = sender.tab?.id
        if (tabId === undefined || sender.documentLifecycle !== 'active') {
          respond({ error: 'The requesting page is no longer active' })
          return true
        }
        const lifetime = new AbortController()
        const abort = () =>
          lifetime.abort(new Error('The requesting page changed or the request expired'))
        const onRemoved = (removedTabId: number) => {
          if (removedTabId === tabId) abort()
        }
        const onUpdated = (updatedTabId: number, update: chrome.tabs.TabChangeInfo) => {
          if (updatedTabId === tabId && (update.status === 'loading' || update.url !== undefined)) {
            abort()
          }
        }
        chrome.tabs.onRemoved.addListener(onRemoved)
        chrome.tabs.onUpdated.addListener(onUpdated)
        const timeout = setTimeout(abort, 120_000)
        viewingKeySource = {
          signal: lifetime.signal,
          dispose: () => {
            clearTimeout(timeout)
            chrome.tabs.onRemoved.removeListener(onRemoved)
            chrome.tabs.onUpdated.removeListener(onUpdated)
          }
        }
      }

      const handling = trustedStorageAccessReady.then(async storageRestricted => {
        if (!storageRestricted) {
          respond({ error: 'Wallet security initialization failed' })
          return
        }

        try {
          if (viewingKeySource) {
            await ensureDAppHandlerReady()
            const { signal } = viewingKeySource
            assertViewingKeyExportAvailable(signal)
            const result = await dappHandler.exportViewingKey(origin, signal)
            assertViewingKeyExportAvailable(signal)
            respond({ result })
            return
          }
          const { chainId, request } = parsedMessage
          if (
            chainId === 'evm' ||
            chainId === 'bitcoin' ||
            chainId === 'solana' ||
            chainId === 'near' ||
            chainId === 'multichain'
          ) {
            await multichainStartupReady
            await multichainRuntime.ready
          }
          if (chainId === 'evm' && !evmFeatureRuntimePolicy.newOperationsEnabled) {
            respond({
              error: {
                code: 4200,
                message: 'The EVM provider is unavailable in this wallet build.'
              }
            })
            return
          }
          if (chainId === 'bitcoin' && !bitcoinFeatureRuntimePolicy.newOperationsEnabled) {
            respond({
              error: {
                code: 4200,
                message: 'The Bitcoin provider is unavailable in this wallet build.'
              }
            })
            return
          }
          if (chainId === 'solana' && !areSolanaOperationsEnabled()) {
            respond({
              error: {
                code: 4200,
                message: 'The Solana provider is unavailable in this wallet build.'
              }
            })
            return
          }
          if (chainId === 'near' && !areNearOperationsEnabled()) {
            respond({
              error: {
                code: 4200,
                message: 'The NEAR provider is unavailable in this wallet build.'
              }
            })
            return
          }
          if (
            isExplicitMultichainConnectRequest(parsedMessage) ||
            (chainId === 'multichain' && request.method === 'wallet_createSession')
          ) {
            const unlockRequired = await needsUnlock({
              hasUnlockSession: () => credentialSession.hasUnlockSession()
            })
            const requestedScopes =
              chainId === 'multichain' &&
              request.params &&
              !Array.isArray(request.params) &&
              isRuntimeRecord(Reflect.get(request.params, 'scopes'))
                ? (Reflect.get(request.params, 'scopes') as Record<string, unknown>)
                : null
            const activeAccount =
              await multichainRuntime.accountNetworksCoordinator.readActiveAccount()
            const automaticSession =
              chainId === 'multichain' &&
              request.method === 'wallet_createSession' &&
              (await dappManager.canAutoConnectSession(origin))
            const needsZcashRuntime = Boolean(
              !automaticSession &&
              requestedScopes &&
              Object.prototype.hasOwnProperty.call(
                requestedScopes,
                getZcashChainId(DEFAULT_NETWORK)
              ) &&
              activeAccount?.chainIds.includes(getZcashChainId(DEFAULT_NETWORK))
            )
            if (unlockRequired) await promptUnlock({ restoreZcashRuntime: needsZcashRuntime })
          }
          const declaredFaviconUrl = parsedMessage.siteMetadata?.faviconUrl
          const tabFaviconUrl = declaredFaviconUrl?.startsWith('data:image/')
            ? declaredFaviconUrl
            : typeof sender.tab?.favIconUrl === 'string' && sender.tab.favIconUrl.length > 0
              ? sender.tab.favIconUrl
              : declaredFaviconUrl
          const tabInfo = {
            ...(sender.tab?.title === undefined ? {} : { title: sender.tab.title }),
            ...(tabFaviconUrl === undefined ? {} : { favIconUrl: tabFaviconUrl }),
            ...(sender.tab?.url === undefined ? {} : { pageUrl: sender.tab.url })
          }
          let result: unknown
          if (chainId === 'shield') {
            result = await handleShieldDappChainRequest({
              method: request.method,
              params: request.params,
              origin,
              getCoordinator: () => multichainRuntime.confidentialFundingCoordinator,
              getService: () => multichainRuntime.shieldService,
              hasUnlockSession: () => credentialSession.hasUnlockSession(),
              promptUnlock: () => promptUnlock(),
              readActiveAccount: () =>
                multichainRuntime.accountNetworksCoordinator.readActiveAccount(),
              requestExternalApproval: (approvalOrigin, action, summary) =>
                dappHandler.requestExternalApproval(approvalOrigin, action, summary)
            })
          } else if (chainId === 'multichain') {
            if (!multichainRuntime.multichainSessionDAppHandler) {
              throw new Error('Multichain session runtime is unavailable')
            }
            const previousChainId =
              request.method === 'wallet_createSession'
                ? (await multichainRuntime.evmDAppOrigins.get(origin)).getCaip2ChainId()
                : null
            result = await multichainRuntime.multichainSessionDAppHandler.request(
              {
                method: request.method as Caip25RuntimeMethod,
                ...(request.params === undefined ? {} : { params: request.params })
              },
              origin,
              tabInfo
            )
            if (previousChainId !== null) await notifyEvmSiteChainChanged(origin, previousChainId)
          } else {
            result = await dispatchDAppChainRequest(chainId, request, origin, tabInfo)
            if (
              isExplicitMultichainConnectRequest(parsedMessage) ||
              request.method === 'zcash_requestAccounts' ||
              request.method === 'zcash_disconnect' ||
              request.method === 'disconnect' ||
              request.method === 'wallet_revokePermissions'
            ) {
              await multichainRuntime.multichainSessionDAppHandler?.notifySessionChanged(origin)
            }
          }
          respond({ result })
        } catch (error) {
          respond({
            error:
              parsedMessage.chainId === 'multichain'
                ? toCaip25ErrorShape(error)
                : parsedMessage.chainId === 'evm'
                  ? toEip1193ErrorShape(error)
                  : parsedMessage.chainId === 'bitcoin'
                    ? toBitcoinProviderErrorShape(error)
                    : parsedMessage.chainId === 'solana' || parsedMessage.chainId === 'near'
                      ? toNativeTransferProviderErrorShape(error)
                      : parsedMessage.chainId === 'shield'
                        ? toShieldProviderErrorShape(error)
                        : error instanceof Error
                          ? error.message
                          : 'dApp request failed'
          })
        }
      })
      void handling.finally(() => viewingKeySource?.dispose())
      return true
    }
  } satisfies MessageHandlers
}
