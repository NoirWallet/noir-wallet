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
import { startImplicitAfterNamedAbandon } from '@/core/chains/near/mnemonic-create'
import { credentialSession } from '../credential-session'
import { createBackgroundNearDAppHandler } from '../near-dapp'
import {
  NearAccountCreationVaultError,
  selectNearAccountCreationKey
} from './near-account-creation-key'
import { observeNearAccountAccess } from './near-account-access-observation'
import { createNearIdentityPinStore } from './near-identity-pin'
import {
  createNearAccountCreationController,
  createNearAccountCreationIntentStore,
  type NearAccountCreationController,
  type NearAccountCreationResult,
  type NearAccountScope
} from './near-named-account'

const NAMED_MESSAGE_KEYS = ['type', 'walletId', 'accountId', 'nearAccountId']
const SCOPE_MESSAGE_KEYS = ['type', 'walletId', 'accountId']

let controllerPromise: Promise<NearAccountCreationController> | null = null

export function handleNearNamedAccountMessage(
  message: Readonly<Record<string, unknown>>
): Promise<NearAccountCreationResult> {
  if (message.type === 'NEAR_NAMED_ACCOUNT_NAME_AVAILABLE') {
    return readNearNamedAccountAvailability(message)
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
    const network = getNearNetworkConfig('mainnet')
    const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
    const account = await rpc.getAccount(message.nearAccountId)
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
    const result = await item.abandon(scope)
    const accountIndex = await readSoftwareAccountIndex(scope)
    startImplicitAfterNamedAbandon(
      result.status,
      DEFAULT_NETWORK,
      () => startImplicitNearAccountCreation(scope),
      accountIndex
    )
    return result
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
  const network = getNearNetworkConfig('mainnet')
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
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
      if (input.kind === 'implicit' && account.accountIndex !== 0) {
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
    chain: {
      viewAccessKey(accountId: string, publicKey: string) {
        return observeNearAccountAccess(rpc, accountId, publicKey)
      },
      async transactionStatus(transactionHash: string, signerId: string) {
        try {
          return (await rpc.getTransactionStatus(transactionHash, signerId)).status
        } catch {
          return 'unavailable' as const
        }
      }
    },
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

async function readSoftwareAccountIndex(scope: NearAccountScope): Promise<number> {
  try {
    const snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
    const account = snapshot?.accounts.find(
      item => item.keyDomainId === scope.walletId && item.id === scope.accountId
    )
    return account?.accountIndex ?? -1
  } catch {
    return -1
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
