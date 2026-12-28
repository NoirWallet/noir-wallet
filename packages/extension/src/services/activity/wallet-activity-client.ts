import { parseActivityReadModel } from '@/core/activity'
import type { ActivityReadOptions } from '@/core/chains/contracts/history'
import { parseChainId } from '@/core/chains/registry'
import { EvmWalletClientError, parseRuntimeError } from '@/ports/runtime/evm-wallet-response'
import {
  createWalletRuntimeClient,
  sendWalletRuntimeMessage,
  type WalletRuntimeMessenger
} from '@/services/chains/wallet-runtime-client'

const { parseClientInput, bindMessenger } = createWalletRuntimeClient(
  'EVM',
  EvmWalletClientError,
  parseRuntimeError
)

export function createWalletActivityReader(sendMessage: WalletRuntimeMessenger) {
  const { send } = bindMessenger(sendMessage, { type: 'GET_ACTIVITY', errors: 'runtime' })
  return async (
    action: 'read' | 'refresh',
    executionMode: ActivityReadOptions['accountMode'] = 'all',
    options: Pick<ActivityReadOptions, 'chainIds' | 'historyPageCount' | 'protocolProvider'> = {}
  ) => {
    const requestedChainIds = options.chainIds
    const chainIds =
      requestedChainIds === undefined
        ? undefined
        : parseClientInput(() => {
            if (requestedChainIds.length === 0 || requestedChainIds.length > 64) {
              throw new Error('Invalid Activity refresh chain IDs')
            }
            const normalized = requestedChainIds.map(chainId => parseChainId(chainId).id)
            if (new Set(normalized).size !== normalized.length) {
              throw new Error('Duplicate Activity refresh chain IDs')
            }
            return Object.freeze(normalized)
          })
    const historyPageCount = options.historyPageCount
    if (
      historyPageCount !== undefined &&
      (!Number.isSafeInteger(historyPageCount) || historyPageCount < 1 || historyPageCount > 10)
    ) {
      throw new EvmWalletClientError('invalid-response', 'Invalid Activity history page count')
    }
    return send(
      {
        type: 'GET_ACTIVITY',
        action,
        executionMode,
        ...(chainIds === undefined ? {} : { chainIds }),
        ...(historyPageCount === undefined ? {} : { historyPageCount }),
        ...(options.protocolProvider === undefined
          ? {}
          : { protocolProvider: options.protocolProvider })
      },
      value => (value === null ? null : parseActivityReadModel(value))
    )
  }
}

export const getWalletActivity = createWalletActivityReader(sendWalletRuntimeMessage)
