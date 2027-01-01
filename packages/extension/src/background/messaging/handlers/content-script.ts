import { backgroundState } from '../../bootstrap/runtime-state'
import { backgroundServices } from '../../bootstrap/services'
import { readActiveWalletScope } from '../../account/active-scope'
import { chainEndpointSettingsCoordinator, walletStorageRepository } from '../../bootstrap/context'
import { chainRuntimes } from '../../bootstrap/chain-runtime'
import { handleNearGasStationFundingMessage } from '../../gas-station/near-gas-station-funding'
import { getDAppProviderBinding, prepareDAppProvider } from '../../dapp/dapp-network'
import { ensureDAppHandlerReady, promptUnlock } from '../../dapp/dapp-entry'
import { assertViewingKeyExportAvailable } from '../../settings/zero-indexer-runtime'
import {
  bindDappDocument,
  getDappSender,
  type DAppTabInfo,
  type DappDocument
} from '../../dapp/dapp-document'
import { dappHandler } from '../../dapp/dapp-handler'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { needsUnlock } from '@/lib/lock-utils'
import { credentialSession } from '../../wallet/credential-session'
import { handleNoirAccountTokenMessage } from '../../wallet/noir-account-token'
import {
  handleGasStationBinding,
  handleGasStationWithdrawal,
  handleGasStationZecAddress,
  handleGasStationZecQuoteViewer
} from '../../gas-station/gas-station'
import {
  handleGasStationMerge,
  handleGasStationSourceBalance
} from '../../gas-station/gas-station-merge'
import { handleGasStationFundingMessage } from '../../gas-station/gas-station-funding-coordinator'
import { isRuntimeRecord, parseDAppRuntimeRequestMessage } from '@/lib/runtime-message-security'
import { getZcashChainId } from '@/core/chains/registry'
import { selectGasStationWithdrawAddresses } from '@/core/gas-station/withdrawal-addresses'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import { isExplicitMultichainConnectRequest } from '../../dapp/dapp-unlock-policy'
import { dappManager } from '../../dapp/dapp-runtime'
import { pendingRequestsManager } from '../../surface/pending-requests'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleGasStationFunding: RuntimeHandler = (runtimeMessage, sender, sendResponse) => {
  handleGasStationFundingMessage(
    runtimeMessage,
    sender,
    sendResponse,
    backgroundServices.gasStationFundingCoordinator
  )
  return true
}

const handleGasStationWithdrawalMessage: RuntimeHandler = (
  runtimeMessage,
  sender,
  sendResponse
) => {
  handleGasStationWithdrawal(runtimeMessage, sender, sendResponse, {
    network: DEFAULT_NETWORK,
    repository: walletStorageRepository,
    readActiveScope: readActiveWalletScope,
    readLocalAddresses: async (accountId, family) => {
      const catalog = await backgroundState.accountNetworksCoordinator.readCatalog()
      const primaryWalletId = catalog
        ? resolveGasStationPrimaryAccountFromCatalog(catalog)?.walletId
        : null
      const account = catalog?.accounts.find(
        item => item.active && item.accountId === accountId && item.walletId === primaryWalletId
      )
      const prefix = family === 'evm' ? 'eip155:' : family === 'solana' ? 'solana:' : 'near:'
      return (
        account?.networks
          .filter(item => item.chainId.startsWith(prefix))
          .flatMap(item => selectGasStationWithdrawAddresses(family, item.addresses)) ?? []
      )
    },
    isUnavailable: () =>
      backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
  })
  return true
}

const handleDappRequest: RuntimeHandler = (runtimeMessage, sender, sendResponse) => {
  const candidateRequestId = runtimeMessage.requestId
  const requestId =
    typeof candidateRequestId === 'string' &&
    candidateRequestId.length > 0 &&
    candidateRequestId.length <= 128
      ? candidateRequestId
      : undefined
  const requester = getDappSender(sender)
  if (!requester) {
    sendResponse({
      ...(requestId ? { requestId } : {}),
      error: 'Unauthorized dApp request sender'
    })
    return true
  }

  const { access, frame } = requester
  const origin = access.siteKey
  let parsedMessage
  try {
    parsedMessage = parseDAppRuntimeRequestMessage(runtimeMessage)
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

  let approvalSource: { signal: AbortSignal; dispose: () => void } | undefined
  const { method, params } = parsedMessage.request
  const invokedRequest =
    method === 'wallet_invokeMethod' && isRuntimeRecord(params)
      ? Reflect.get(params, 'request')
      : null
  if (
    method === 'zcash_exportViewingKey' ||
    method === 'zcash_signBonsaiMessage' ||
    (isRuntimeRecord(invokedRequest) && invokedRequest.method === 'zcash_signBonsaiMessage')
  ) {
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
    approvalSource = {
      signal: lifetime.signal,
      dispose: () => {
        clearTimeout(timeout)
        chrome.tabs.onRemoved.removeListener(onRemoved)
        chrome.tabs.onUpdated.removeListener(onUpdated)
      }
    }
  }

  let sourceDocument: DappDocument | undefined
  const binding = getDAppProviderBinding(parsedMessage.chainId)
  const handling = backgroundServices.trustedStorageAccessReady.then(async storageRestricted => {
    if (!storageRestricted) {
      respond({ error: 'Wallet security initialization failed' })
      return
    }

    try {
      sourceDocument = await bindDappDocument(
        frame,
        parsedMessage.chainId,
        parsedMessage.request.method
      )
      if (approvalSource && method === 'zcash_exportViewingKey') {
        await ensureDAppHandlerReady()
        const { signal } = approvalSource
        assertViewingKeyExportAvailable(signal)
        const result = await dappHandler.exportViewingKey(origin, signal, sourceDocument)
        assertViewingKeyExportAvailable(signal)
        respond({ result })
        return
      }
      const { chainId, request } = parsedMessage
      const unavailable = await prepareDAppProvider(binding)
      if (unavailable) {
        respond({ error: unavailable })
        return
      }
      const isConnect = isExplicitMultichainConnectRequest(parsedMessage)
      if (isConnect) {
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
        const activeAccount = await backgroundState.accountNetworksCoordinator.readActiveAccount()
        const automaticSession =
          access.allowFirstPartyAutoConnect &&
          chainId === 'multichain' &&
          request.method === 'wallet_createSession' &&
          (await dappManager.canAutoConnectSession(origin))
        const needsZcashRuntime = Boolean(
          !automaticSession &&
          requestedScopes &&
          Object.prototype.hasOwnProperty.call(requestedScopes, getZcashChainId(DEFAULT_NETWORK)) &&
          activeAccount?.chainIds.includes(getZcashChainId(DEFAULT_NETWORK))
        )
        if (unlockRequired) {
          await promptUnlock({
            restoreZcashRuntime: needsZcashRuntime,
            sourceWindowId: sender.tab?.windowId
          })
        }
      }
      const declaredFaviconUrl = parsedMessage.siteMetadata?.faviconUrl
      const tabFaviconUrl = declaredFaviconUrl?.startsWith('data:image/')
        ? declaredFaviconUrl
        : typeof sender.tab?.favIconUrl === 'string' && sender.tab.favIconUrl.length > 0
          ? sender.tab.favIconUrl
          : declaredFaviconUrl
      sourceDocument?.signal.throwIfAborted()
      const tabInfo: DAppTabInfo = {
        access,
        ...(approvalSource && { signal: approvalSource.signal }),
        windowId: sender.tab?.windowId,
        ...(sourceDocument
          ? { sourceDocument, pageUrl: sender.url, favIconUrl: declaredFaviconUrl }
          : { title: sender.tab?.title, favIconUrl: tabFaviconUrl, pageUrl: sender.tab?.url })
      }
      const result = await binding.dispatch(request, origin, tabInfo)
      if (
        binding.notifySessionChanges &&
        (isConnect ||
          request.method === 'zcash_requestAccounts' ||
          request.method === 'zcash_disconnect' ||
          request.method === 'disconnect' ||
          request.method === 'wallet_revokePermissions')
      ) {
        await backgroundState.multichainSessionDAppHandler?.notifySessionChanged(origin, {
          request: tabInfo
        })
      }
      respond({ result })
    } catch (error) {
      respond({ error: binding.toError(error) })
    }
  })
  void handling.finally(() => {
    sourceDocument?.dispose()
    approvalSource?.dispose()
  })
  return true
}

export const contentScriptHandlers: RuntimeHandlerMap = {
  GET_NOIR_ACCOUNT_TOKEN: (runtimeMessage, sender, sendResponse) => {
    handleNoirAccountTokenMessage(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      repository: walletStorageRepository,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  GAS_STATION_FUNDING_START: handleGasStationFunding,
  GAS_STATION_FUNDING_GET: handleGasStationFunding,
  GAS_STATION_BIND_ADDRESS: (runtimeMessage, sender, sendResponse) => {
    handleGasStationBinding(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  GAS_STATION_ZEC_ADDRESS: (runtimeMessage, sender, sendResponse) => {
    handleGasStationZecAddress(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  GAS_STATION_ZEC_QUOTE_VIEWER: (runtimeMessage, sender, sendResponse) => {
    handleGasStationZecQuoteViewer(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  READ_NEAR_GAS_STATION_FUNDING: (runtimeMessage, sender, sendResponse) => {
    handleNearGasStationFundingMessage(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending,
      readQuote: async quoteHandle => {
        if (!backgroundServices.rheaSwapSessions) throw new Error('RHEA Swap is unavailable')
        return backgroundServices.rheaSwapSessions.readQuoteSecurityContext(quoteHandle)
      },
      readPendingSwapFunding: async quoteHandle =>
        backgroundState.swapActions?.readNearPendingFunding(quoteHandle) ?? null,
      readPendingNearTransfer: async transactionId =>
        chainRuntimes.near.controller()?.getPendingApproval(transactionId) ?? null,
      readPendingDAppFunding: async requestId => {
        const request = pendingRequestsManager.get(requestId)
        if (request?.action !== 'nearTransaction') return null
        const data = request.data as Record<string, unknown> | undefined
        const nearFee =
          data?.nearFee !== null && typeof data?.nearFee === 'object'
            ? (data.nearFee as Record<string, unknown>)
            : null
        const signerId = (
          data?.review as { summary?: { fields?: Record<string, unknown> } } | undefined
        )?.summary?.fields?.signerId
        if (
          !nearFee ||
          typeof signerId !== 'string' ||
          ![
            'depositsRaw',
            'storageReserveRaw',
            'maximumFeeRaw',
            'gasUnits',
            'requiredNativeRaw'
          ].every(key => typeof nearFee[key] === 'string')
        ) {
          return null
        }
        return {
          signerId,
          depositsRaw: nearFee.depositsRaw as string,
          storageReserveRaw: nearFee.storageReserveRaw as string,
          maximumFeeRaw: nearFee.maximumFeeRaw as string,
          gasUnits: nearFee.gasUnits as string,
          requiredNativeRaw: nearFee.requiredNativeRaw as string
        }
      },
      readConfidentialPlan: async planId => {
        const coordinator = backgroundState.confidentialFundingCoordinator
        if (!coordinator) throw new Error('Shield funding is unavailable')
        return coordinator.getPlan(planId)
      },
      readEndpointSettings: () => chainEndpointSettingsCoordinator.read()
    })
    return true
  },
  GAS_STATION_SOURCE_BALANCE: (runtimeMessage, sender, sendResponse) => {
    handleGasStationSourceBalance(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      repository: walletStorageRepository,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  GAS_STATION_MERGE: (runtimeMessage, sender, sendResponse) => {
    handleGasStationMerge(runtimeMessage, sender, sendResponse, {
      network: DEFAULT_NETWORK,
      repository: walletStorageRepository,
      readActiveScope: readActiveWalletScope,
      isUnavailable: () =>
        backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
    })
    return true
  },
  GAS_STATION_WITHDRAWAL: handleGasStationWithdrawalMessage,
  DAPP_REQUEST: handleDappRequest
}
