import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  createNearAccessKeyStore,
  type NearAccessKeyStoragePort
} from '@/core/chains/near/access-keys'
import { getNearNetworkConfig } from '@/config/networks'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import { submitNearAccountCreation } from '@/infrastructure/chains/near/account-creation'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import { logger } from '@/lib/logger'
import {
  DEFAULT_NETWORK,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from '@/lib/runtime-network'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'

import { isNearNamedAccountId } from '@/core/chains/near/account-name'
import { deleteNearMlDsaRecords } from '@/core/chains/near/mnemonic-create'
import { credentialSession } from '../credential-session'
import { createBackgroundNearDAppHandler } from '../near-dapp'
import {
  NearAccountCreationVaultError,
  selectNearAccountCreationKey
} from './near-account-creation-key'
import { readNearCreationAccessKey } from './near-account-access-observation'
import { createNearIdentityPinStore } from './near-identity-pin'
import {
  createNearChainOpener,
  type NearChainOpenOutcome,
  type NearChainOpener
} from './near-chain-open'
import { deriveNearChainOpenKeys } from './near-chain-open-keys'
import { deriveNearChoiceKeys } from './near-mnemonic-import'
import {
  createNearAccountCreationController,
  createNearAccountCreationIntentStore,
  type NearAccountCreationChain,
  type NearAccountCreationController,
  type NearAccountCreationResult,
  type NearAccountScope
} from './near-named-account'

const NAMED_MESSAGE_KEYS = ['type', 'walletId', 'accountId', 'nearAccountId']
const SCOPE_MESSAGE_KEYS = ['type', 'walletId', 'accountId']
const CHAIN_OPEN_PHRASE_KEYS = ['type', 'mnemonic', 'kind', 'accountId']
const CHAIN_OPEN_ACCOUNT_KEYS = [
  'type',
  'walletId',
  'derivationIndex',
  'kind',
  'nearAccountId',
  'wordCount'
]

let controllerPromise: Promise<NearAccountCreationController> | null = null
let chainOpenerSingleton: NearChainOpener | null = null
let nearRpc: ReturnType<typeof createConfiguredNearRpcClient> | undefined

function sharedNearRpc(): ReturnType<typeof createConfiguredNearRpcClient> {
  if (!nearRpc) {
    const network = getNearNetworkConfig('mainnet')
    nearRpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  }
  return nearRpc
}

export function handleNearNamedAccountMessage(
  message: Readonly<Record<string, unknown>>
): Promise<NearAccountCreationResult> {
  if (message.type === 'NEAR_NAMED_ACCOUNT_NAME_AVAILABLE') {
    return readNearNamedAccountAvailability(message)
  }
  if (
    message.type === 'NEAR_CHAIN_OPEN_PHRASE' ||
    message.type === 'NEAR_CHAIN_OPEN_ABORT' ||
    message.type === 'NEAR_CHAIN_OPEN_ACCOUNT'
  ) {
    return handleNearChainOpenMessage(message).catch(() => ({ status: 'unavailable' as const }))
  }
  return controller()
    .then(item => dispatch(item, message))
    .catch(() => ({ status: 'unavailable' as const }))
}

async function readNearNamedAccountAvailability(
  message: Readonly<Record<string, unknown>>
): Promise<NearAccountCreationResult> {
  if (typeof message.nearAccountId !== 'string' || !isNearNamedAccountId(message.nearAccountId)) {
    return { status: 'unavailable' }
  }
  try {
    if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
    if (DEFAULT_NETWORK !== 'mainnet') return { status: 'unavailable' }
    const account = await sharedNearRpc().getAccount(message.nearAccountId)
    return account === null ? { status: 'available' } : { status: 'taken' }
  } catch {
    return { status: 'unavailable' }
  }
}

export function resumeNearAccountCreation(): Promise<void> {
  return controller()
    .then(item => item.resume())
    .catch(() => undefined)
}

export function startImplicitNearAccountCreation(
  scope: NearAccountScope
): Promise<NearAccountCreationResult> {
  return controller()
    .then(item => item.startImplicit(scope))
    .catch(() => ({ status: 'unavailable' as const }))
}

function controller(): Promise<NearAccountCreationController> {
  controllerPromise ??= Promise.resolve(createNearAccountCreationController(productionDeps()))
  return controllerPromise
}

async function dispatch(
  item: NearAccountCreationController,
  message: Readonly<Record<string, unknown>>
): Promise<NearAccountCreationResult> {
  const scope = readScope(message)
  if (!scope) return { status: 'invalid', reason: 'named-account' }
  if (message.type === 'NEAR_NAMED_ACCOUNT_STATUS') {
    if (!exactKeys(message, SCOPE_MESSAGE_KEYS))
      return { status: 'invalid', reason: 'named-account' }
    return item.status(scope)
  }
  if (message.type === 'NEAR_NAMED_ACCOUNT_ABANDON') {
    if (!exactKeys(message, SCOPE_MESSAGE_KEYS))
      return { status: 'invalid', reason: 'named-account' }
    return item.abandon(scope)
  }
  if (message.type === 'NEAR_NAMED_ML_DSA_DELETE') {
    if (!exactKeys(message, SCOPE_MESSAGE_KEYS))
      return { status: 'invalid', reason: 'named-account' }
    return deleteMlDsaRecords(scope)
  }
  if (message.type === 'NEAR_IMPLICIT_ACCOUNT_CREATE') {
    if (!exactKeys(message, SCOPE_MESSAGE_KEYS)) {
      return { status: 'invalid', reason: 'implicit-account' }
    }
    return item.startImplicit(scope)
  }
  if (message.type !== 'NEAR_NAMED_ACCOUNT_CHECK' && message.type !== 'NEAR_NAMED_ACCOUNT_CREATE') {
    return { status: 'invalid', reason: 'named-account' }
  }
  if (!exactKeys(message, NAMED_MESSAGE_KEYS) || typeof message.nearAccountId !== 'string') {
    return { status: 'invalid', reason: 'named-account' }
  }
  const request = { ...scope, nearAccountId: message.nearAccountId }
  return message.type === 'NEAR_NAMED_ACCOUNT_CHECK' ? item.check(request) : item.create(request)
}

function productionDeps() {
  const repository = new IndexedDbStorageV2Repository()
  const storage = chromeLocalStorage()
  const keyStore = createNearAccessKeyStore(chromeAccessKeyStorage())
  const rpc = sharedNearRpc()
  const pea = new NearMultichainSigningClient({ credentials: credentialSession })
  return {
    now: () => Date.now(),
    sleep: waitForDelayOrAbort,
    async network() {
      if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
      return DEFAULT_NETWORK
    },
    async loadKey(
      input: NearAccountScope & { kind: 'named' | 'implicit'; nearAccountId?: string }
    ) {
      const snapshot = await readActiveStorageV2Snapshot(repository)
      if (!snapshot) throw new NearAccountCreationVaultError('unavailable')
      const account = snapshot.accounts.find(
        item => item.keyDomainId === input.walletId && item.id === input.accountId
      )
      const keyDomain = snapshot.keyDomains.find(item => item.id === input.walletId)
      if (!account || keyDomain?.source.kind !== 'software') {
        throw new NearAccountCreationVaultError('unsupported')
      }
      const needsPrivateExecutionAddress =
        input.kind === 'implicit' ||
        (typeof input.nearAccountId === 'string' && /^[0-9a-f]{64}$/.test(input.nearAccountId))
      let privateExecutionAddress: string | null = null
      if (needsPrivateExecutionAddress) {
        try {
          privateExecutionAddress = (
            await pea.deriveNearPea(parseKeyDomainId(input.walletId), account.accountIndex)
          ).address
        } catch {
          throw new NearAccountCreationVaultError('unavailable')
        }
      }
      return selectNearAccountCreationKey({
        snapshot,
        walletId: input.walletId,
        accountId: input.accountId,
        kind: input.kind,
        records: await keyStore.read({
          walletId: input.walletId,
          accountId: input.accountId,
          chainId: 'near:mainnet'
        }),
        privateExecutionAddress
      })
    },
    chain: creationChain(rpc),
    submit: submitNearAccountCreation,
    intents: createNearAccountCreationIntentStore(storage, withMetadataLock),
    keys: keyStore,
    pins: createNearIdentityPinStore(storage, withMetadataLock),
    async notifyAccountsChanged() {
      await createBackgroundNearDAppHandler().notifyAccountsChanged()
    },
    recordDiagnostic(stage: string) {
      logger.warn(stage)
    }
  }
}

function creationChain(rpc: ReturnType<typeof sharedNearRpc>): NearAccountCreationChain {
  return {
    async viewAccount(accountId: string, signal?: AbortSignal) {
      try {
        const account = await rpc.getAccount(accountId, signal)
        return account === null ? 'missing-account' : 'present'
      } catch (error) {
        if (signal?.aborted) throw error
        return 'unknown'
      }
    },
    viewAccessKey(accountId: string, publicKey: string, signal?: AbortSignal) {
      return readNearCreationAccessKey(rpc, accountId, publicKey, signal)
    },
    async transactionStatus(transactionHash: string, signerId: string, signal?: AbortSignal) {
      try {
        const status = (await rpc.getTransactionStatus(transactionHash, signerId, signal)).status
        // Optimistic execution is not final. Account creation keeps polling.
        return status === 'executed' ? 'confirming' : status
      } catch (error) {
        if (signal?.aborted) throw error
        return 'unavailable' as const
      }
    }
  }
}

function chainOpener(): NearChainOpener {
  chainOpenerSingleton ??= createNearChainOpener({
    now: () => Date.now(),
    sleep: waitForDelayOrAbort,
    chain: creationChain(sharedNearRpc()),
    submit: submitNearAccountCreation,
    session: {
      async get(key) {
        const stored = await chrome.storage.session.get(key)
        return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined
      },
      async set(key, value) {
        await chrome.storage.session.set({ [key]: value })
      },
      async remove(key) {
        await chrome.storage.session.remove(key)
      }
    }
  })
  return chainOpenerSingleton
}

async function handleNearChainOpenMessage(
  message: Readonly<Record<string, unknown>>
): Promise<NearAccountCreationResult> {
  if (message.type === 'NEAR_CHAIN_OPEN_ACCOUNT') {
    if (
      !exactKeys(message, CHAIN_OPEN_ACCOUNT_KEYS) ||
      typeof message.walletId !== 'string' ||
      typeof message.derivationIndex !== 'number' ||
      (message.kind !== 'named' && message.kind !== 'implicit') ||
      typeof message.nearAccountId !== 'string' ||
      (message.wordCount !== 12 && message.wordCount !== 24)
    ) {
      return { status: 'invalid', reason: 'named-account' }
    }
    return openNearChainForExistingWallet({
      walletId: message.walletId,
      accountIndex: message.derivationIndex,
      kind: message.kind,
      nearAccountId: message.nearAccountId,
      wordCount: message.wordCount
    })
  }
  if (message.type === 'NEAR_CHAIN_OPEN_ABORT') {
    if (!exactKeys(message, ['type'])) return { status: 'invalid', reason: 'named-account' }
    chainOpener().abort()
    return { status: 'abandoned' }
  }
  if (
    message.type !== 'NEAR_CHAIN_OPEN_PHRASE' ||
    !exactKeys(message, CHAIN_OPEN_PHRASE_KEYS) ||
    typeof message.mnemonic !== 'string' ||
    (message.kind !== 'named' && message.kind !== 'implicit') ||
    typeof message.accountId !== 'string'
  ) {
    return { status: 'invalid', reason: 'named-account' }
  }
  if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
  if (DEFAULT_NETWORK !== 'mainnet') return { status: 'unsupported' }
  try {
    const keys = await deriveNearChainOpenKeys({
      mnemonic: message.mnemonic,
      kind: message.kind,
      accountId: message.accountId
    })
    const opened = await chainOpener().open(keys)
    return nearChainOpenCreationResult(opened)
  } catch {
    return { status: 'unavailable' }
  }
}

export async function openNearChainForExistingWallet(input: {
  readonly walletId: string
  readonly accountIndex: number
  readonly kind: 'named' | 'implicit'
  readonly nearAccountId: string
  readonly wordCount: 12 | 24
}): Promise<NearAccountCreationResult> {
  if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
  if (DEFAULT_NETWORK !== 'mainnet') return { status: 'unsupported' }
  try {
    const derived = await deriveNearChoiceKeys({
      walletId: input.walletId,
      accountIndex: input.accountIndex,
      wordCount: input.wordCount
    })
    if (input.kind === 'implicit' && input.nearAccountId !== derived.implicitAddress) {
      return { status: 'invalid', reason: 'named-account' }
    }
    const publicKeys =
      input.kind === 'named' && derived.mlDsaPublicKey !== null
        ? [derived.publicKey, derived.mlDsaPublicKey]
        : [derived.publicKey]
    const opened = await chainOpener().open({
      kind: input.kind,
      accountId: input.kind === 'implicit' ? derived.implicitAddress : input.nearAccountId,
      publicKeys,
      implicitAddress: derived.implicitAddress,
      privateExecutionAddress: null
    })
    return nearChainOpenCreationResult(opened)
  } catch {
    return { status: 'unavailable' }
  }
}

function nearChainOpenCreationResult(opened: NearChainOpenOutcome): NearAccountCreationResult {
  if (opened.status === 'invalid') return { status: 'invalid', reason: 'named-account' }
  if (opened.status === 'created') return opened
  if (opened.status === 'rejected' || opened.status === 'unavailable') {
    return opened.message
      ? { status: opened.status, message: opened.message }
      : { status: opened.status }
  }
  return { status: opened.status }
}

async function deleteMlDsaRecords(scope: NearAccountScope): Promise<NearAccountCreationResult> {
  try {
    const keyStore = createNearAccessKeyStore(chromeAccessKeyStorage())
    const records = await keyStore.read({
      walletId: scope.walletId,
      accountId: scope.accountId,
      chainId: 'near:mainnet'
    })
    await deleteNearMlDsaRecords({
      records,
      deleteRecord: publicKey =>
        keyStore.deleteRecord(scope.walletId, scope.accountId, 'near:mainnet', publicKey)
    })
    return { status: 'idle' }
  } catch {
    return { status: 'unavailable' }
  }
}

function readScope(message: Readonly<Record<string, unknown>>): NearAccountScope | null {
  if (typeof message.walletId !== 'string' || typeof message.accountId !== 'string') return null
  if (
    message.walletId.length === 0 ||
    message.accountId.length === 0 ||
    message.walletId.trim() !== message.walletId ||
    message.accountId.trim() !== message.accountId
  ) {
    return null
  }
  return { walletId: message.walletId, accountId: message.accountId }
}

function exactKeys(message: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  const actual = Object.keys(message)
  return (
    actual.length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(message, key))
  )
}

function chromeLocalStorage() {
  return {
    async get(key: string) {
      const stored = await chrome.storage.local.get(key)
      return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined
    },
    async set(key: string, value: unknown) {
      await chrome.storage.local.set({ [key]: value })
    }
  }
}

function chromeAccessKeyStorage(): NearAccessKeyStoragePort {
  return {
    async get(keys) {
      const stored = await chrome.storage.local.get([...keys])
      const result: Record<string, unknown> = {}
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
      }
      return result
    },
    async set(values) {
      await chrome.storage.local.set({ ...values })
    }
  }
}
