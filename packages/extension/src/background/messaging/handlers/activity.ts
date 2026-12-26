import { backgroundState } from '../../bootstrap/runtime-state'
import { chainEndpointSettingsCoordinator } from '../../bootstrap/context'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { resolveActiveEvmNetworkConfig } from '@/core/chains/evm-runtime-config'
import { credentialSession } from '../../wallet/credential-session'
import { readZcashTransparentDiscoveries } from '../../chains/zcash/zcash-receive-confirmations'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { createEvmWalletRuntimeError } from '@/core/chains/evm'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'

import type { RuntimeHandler, RuntimeHandlerMap } from '../types'

const handleClearEvmActivity: RuntimeHandler = (message, _sender, sendResponse) => {
  void Promise.resolve()
    .then(async () => {
      if (!backgroundState.evmTransferRouter) throw new Error('EVM transfers are unavailable')
      const count = await backgroundState.evmTransferRouter.clearActivity(
        message.chainId as string,
        {
          keyDomainId: parseKeyDomainId(message.walletId),
          accountId: parseAccountId(message.accountId)
        },
        async () => {
          const settings = await chainEndpointSettingsCoordinator.read()
          if (
            backgroundState.networkRestartRequired ||
            message.networkMode !== DEFAULT_NETWORK ||
            backgroundState.walletLockCleanupPending ||
            resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings).chainId !== message.chainId ||
            !(await credentialSession.hasUnlockSession())
          ) {
            throw new Error('The wallet is locked or the active network changed')
          }
        }
      )
      if (count > 0)
        void chrome.runtime.sendMessage({ type: 'TRANSACTION_UPDATED' }).catch(() => {})
      sendResponse({ result: count })
    })
    .catch(() =>
      sendResponse({
        error: 'Could not clear activity. Check the account and network and try again.'
      })
    )
  return true
}

const handleGetActivity: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundState.activityCoordinator
    .readActive({
      forDisplay: true,
      includeSupplemental: message.action !== 'read',
      accountMode: message.executionMode ?? 'all',
      chainIds: Array.isArray(message.chainIds) ? message.chainIds : undefined,
      historyPageCount: message.historyPageCount,
      protocolProvider: message.protocolProvider
    })
    .then(result => {
      const zcashDiscoveryTxids =
        result && !message.protocolProvider && message.executionMode !== 'private'
          ? readZcashTransparentDiscoveries(
              DEFAULT_NETWORK,
              result.scope.keyDomainId,
              result.scope.accountId
            )
          : []
      sendResponse({
        result: zcashDiscoveryTxids.length ? { ...result, zcashDiscoveryTxids } : result
      })
    })
    .catch(error => {
      console.warn(
        '[Background] Activity request failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({
        error: createEvmWalletRuntimeError('request-failed')
      })
    })
  return true
}

const handleGetBitcoinActivity: RuntimeHandler = (message, _sender, sendResponse) => {
  void backgroundState.activityCoordinator
    .readActive({ includeSupplemental: message.action !== 'read', accountMode: 'main' })
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.warn(
        '[Background] Bitcoin Activity request failed:',
        error instanceof Error ? error.name : 'UnknownError'
      )
      sendResponse({
        error: createBitcoinWalletRuntimeError('request-failed')
      })
    })
  return true
}

export const activityHandlers: RuntimeHandlerMap = {
  CLEAR_EVM_ACTIVITY: handleClearEvmActivity,
  GET_ACTIVITY: handleGetActivity,
  GET_BITCOIN_ACTIVITY: handleGetBitcoinActivity
}
