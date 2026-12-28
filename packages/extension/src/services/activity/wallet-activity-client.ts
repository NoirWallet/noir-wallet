import { fastRecheckMode } from '@/config/multichain-feature-flags'
import { parseActivityReadModel, type ActivityItem } from '@/core/activity'
import { resolveActivityChainId } from '@/core/activity/activity-chain'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import type { ActivityReadOptions } from '@/core/chains/contracts/history'
import { parseChainId } from '@/core/chains/registry'
import { EvmWalletClientError, parseRuntimeError } from '@/core/chains/evm/runtime-response'
import {
  createWalletRuntimeClient,
  sendWalletRuntimeMessage,
  type WalletRuntimeMessenger
} from '@/services/chains/wallet-runtime-client'

const { parseClientInput, bindMessenger } = createWalletRuntimeClient(
  'evm',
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

function pendingChain(chainId: string | undefined, status: ActivityItem['status']) {
  if (!chainId || (status !== 'signed' && status !== 'broadcast' && status !== 'confirming'))
    return []
  return fastRecheckMode(chainFamilyForId(chainId)) === 'scoped' ? [chainId] : []
}

export function pendingActivityChainKey(items: readonly ActivityItem[]) {
  return [
    ...new Set(items.flatMap(item => pendingChain(resolveActivityChainId(item), item.status)))
  ]
    .sort()
    .join(',')
}

export function pendingOriginChainKey(item: ActivityItem) {
  if (item.source !== 'wallet-v2') return ''
  const origins = item.segments.flatMap(segment =>
    segment.role === 'origin' && segment.target.kind === 'onchain'
      ? pendingChain(segment.target.chainId, segment.status)
      : []
  )
  return [...new Set(origins)].sort().join(',')
}

export async function recheckPendingActivity(chainKey: string) {
  const families = new Set(chainKey.split(',').map(chainFamilyForId))
  await Promise.allSettled(
    [...families].flatMap(family =>
      fastRecheckMode(family) === 'scoped'
        ? [sendWalletRuntimeMessage({ type: 'RECHECK_FAST_PENDING_TRANSACTIONS', family })]
        : []
    )
  )
}
