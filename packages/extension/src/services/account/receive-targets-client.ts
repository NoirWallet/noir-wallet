import { hasExactKeys, readRecord } from '@/lib/record'
import { parseAccountId, type AccountId } from '@/core/accounts/domain'
import type { AdditionalReceiveTarget } from '@/core/chains/contracts/receive-target'
import { decodeReceiveTarget } from '@/core/chains/receive-targets'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  type AddressGatedChainRegistry,
  type ChainDefinition
} from '@/core/chains/registry'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { parseStorageV2GenerationId } from '@/infrastructure/persistence/schema'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'

export type AdditionalReceiveTargetView = AdditionalReceiveTarget<{ chain: ChainDefinition }>

export interface AdditionalReceiveTargetsView {
  readonly generationId: StorageV2GenerationId
  readonly keyDomainId: KeyDomainId
  readonly accountId: AccountId
  readonly targets: readonly AdditionalReceiveTargetView[]
}

export type ReceiveTargetsRuntimeMessenger = (
  message: Readonly<Record<string, unknown>>
) => Promise<unknown>

export class ReceiveTargetsClientError extends Error {
  constructor(
    readonly code: 'invalid-response' | 'unavailable',
    message: string
  ) {
    super(message)
    this.name = 'ReceiveTargetsClientError'
  }
}

function assertExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string
): void {
  if (!hasExactKeys(value, keys)) {
    throw new Error(`${label} has invalid fields`)
  }
}

function parseTarget(
  value: unknown,
  chains: AddressGatedChainRegistry
): AdditionalReceiveTargetView {
  const target = readRecord(value, 'Receive target')
  if (typeof target.chainId !== 'string') {
    throw new Error('Receive target has invalid values')
  }
  const chain = chains.resolve(target.chainId)
  return Object.freeze({ chain, ...decodeReceiveTarget(chain, target) })
}

function parseResponse(
  value: unknown,
  expected: { readonly keyDomainId: KeyDomainId; readonly accountId: AccountId },
  chains: AddressGatedChainRegistry
): AdditionalReceiveTargetsView | null {
  try {
    const response = readRecord(value, 'Receive targets response')
    if (Object.prototype.hasOwnProperty.call(response, 'error')) {
      assertExactKeys(response, ['error'], 'Receive targets error response')
      if (response.error !== 'Receive targets unavailable') {
        throw new Error('Invalid receive targets error')
      }
      throw new ReceiveTargetsClientError('unavailable', 'Additional networks are unavailable')
    }
    assertExactKeys(response, ['result'], 'Receive targets result response')
    if (response.result === null) return null
    const result = readRecord(response.result, 'Receive targets result')
    assertExactKeys(
      result,
      ['generationId', 'keyDomainId', 'accountId', 'targets'],
      'Receive targets result'
    )
    const keyDomainId = parseKeyDomainId(result.keyDomainId)
    const accountId = parseAccountId(result.accountId)
    if (keyDomainId !== expected.keyDomainId || accountId !== expected.accountId) {
      throw new Error('Receive targets do not match the active Account')
    }
    if (!Array.isArray(result.targets) || result.targets.length > chains.list().length) {
      throw new Error('Invalid receive target list')
    }
    const targets = result.targets.map(target => parseTarget(target, chains))
    const chainIds = new Set(targets.map(target => target.chain.id))
    if (chainIds.size !== targets.length) throw new Error('Duplicate receive target chain')
    return Object.freeze({
      generationId: parseStorageV2GenerationId(result.generationId),
      keyDomainId,
      accountId,
      targets: Object.freeze(targets)
    })
  } catch (error) {
    if (error instanceof ReceiveTargetsClientError) throw error
    throw new ReceiveTargetsClientError('invalid-response', 'Invalid receive targets response')
  }
}

export function createReceiveTargetsClient(
  sendMessage: ReceiveTargetsRuntimeMessenger,
  chains?: AddressGatedChainRegistry
) {
  return Object.freeze({
    getAdditionalTargets: async (scope: {
      readonly keyDomainId: string
      readonly accountId: string
    }): Promise<AdditionalReceiveTargetsView | null> => {
      const expected = Object.freeze({
        keyDomainId: parseKeyDomainId(scope.keyDomainId),
        accountId: parseAccountId(scope.accountId)
      })
      const response = await sendMessage({
        type: 'GET_ADDITIONAL_RECEIVE_TARGETS',
        walletId: expected.keyDomainId,
        accountId: expected.accountId
      })
      return parseResponse(response, expected, chains ?? resolveProductionChains())
    }
  })
}

function resolveProductionChains(): AddressGatedChainRegistry {
  const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings())
  return createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(
      DEFAULT_NETWORK,
      catalog.filter(network => network.source === 'custom')
    )
  )
}

export const receiveTargetsClient = createReceiveTargetsClient(message =>
  chrome.runtime.sendMessage(message)
)
