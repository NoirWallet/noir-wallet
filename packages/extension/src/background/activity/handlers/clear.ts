import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import { request } from '@/lib/runtime-request'
import { parseAccountId } from '@/core/accounts/domain'
import { resolveActiveEvmNetworkConfig } from '@/core/chains/evm-runtime-config'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { credentialSession } from '../../wallet/session/credential-session'
import type { MessageHandler } from '../../message-dispatch'
import type { ActivityMessageType } from '../message-types'
import { runtimeFailure } from '@/background/runtime/response'
import type { ActivityMessageHandlerDeps } from './support'

type ActivityClearMessageType = Extract<ActivityMessageType, 'activity/clear||evm'>

export function createActivityClear(deps: ActivityMessageHandlerDeps) {
  const {
    chainEndpointSettingsCoordinator,
    getNetworkRestartRequired,
    multichainRuntime,
    walletSessionLifecycle
  } = deps
  return {
    'activity/clear||evm'(message, _sender, sendResponse) {
      void Promise.resolve()
        .then(async () => {
          if (!multichainRuntime.evmTransferRouter) throw new Error('EVM transfers are unavailable')
          const count = await multichainRuntime.evmTransferRouter.clearActivity(
            message.chainId as string,
            {
              keyDomainId: parseKeyDomainId(message.walletId),
              accountId: parseAccountId(message.accountId)
            },
            async () => {
              const settings = await chainEndpointSettingsCoordinator.read()
              if (
                getNetworkRestartRequired() ||
                message.networkMode !== DEFAULT_NETWORK ||
                walletSessionLifecycle.isLockCleanupPending ||
                resolveActiveEvmNetworkConfig(DEFAULT_NETWORK, settings).chainId !==
                  message.chainId ||
                !(await credentialSession.hasUnlockSession())
              ) {
                throw new Error('The wallet is locked or the active network changed')
              }
            }
          )
          if (count > 0) void request({ type: 'activity/updated' }).catch(() => {})
          sendResponse(count)
        })
        .catch(() =>
          sendResponse(
            runtimeFailure('Could not clear activity. Check the account and network and try again.')
          )
        )
      return true
    }
  } satisfies Record<ActivityClearMessageType, MessageHandler>
}

export const clearRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'activity/clear',
    auth: 'session',
    action: '',
    chain: 'evm',
    handler: 'activity/clear||evm',
    parsed: true,
    keepPayloadAction: false
  }
]
