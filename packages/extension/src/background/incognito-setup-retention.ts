import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { supportsNearPrivateExecution } from '@/core/chains/near'
import { dappExecutionModeCoordinator } from './dapp-execution-mode'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import {
  INCOGNITO_SETUP_RETENTION_STORAGE_KEY,
  IncognitoSetupRetention,
  restoreRetainedIncognitoSetup,
  type PersistedIncognitoSetupRetention
} from '@/core/dapp/incognito-setup-retention'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { credentialSession } from './credential-session'

class ChromeIncognitoSetupRetentionRepository {
  async read(): Promise<unknown> {
    const stored = await chrome.storage.local.get(INCOGNITO_SETUP_RETENTION_STORAGE_KEY)
    return stored[INCOGNITO_SETUP_RETENTION_STORAGE_KEY]
  }

  async write(value: PersistedIncognitoSetupRetention): Promise<void> {
    await chrome.storage.local.set({ [INCOGNITO_SETUP_RETENTION_STORAGE_KEY]: value })
  }

  async clear(): Promise<void> {
    await chrome.storage.local.remove(INCOGNITO_SETUP_RETENTION_STORAGE_KEY)
  }
}

const retention = new IncognitoSetupRetention(new ChromeIncognitoSetupRetentionRepository())
const storageRepository = new IndexedDbStorageV2Repository()
const evmPeaDerivation = new EvmMultichainSigningClient({ credentials: credentialSession })
const nearPeaDerivation = new NearMultichainSigningClient({ credentials: credentialSession })
const rememberedScopes = new Set<string>()

function scopeKey(scope: DAppExecutionModeScope): string {
  return JSON.stringify([scope.network, scope.keyDomainId, scope.accountId])
}

/**
 * Derivation needs an unlocked credential. A miss leaves the address unknown
 * and must not erase a fingerprint already stored for this key.
 */
async function derivedAddress(derive: () => Promise<string>): Promise<string | null> {
  try {
    return await derive()
  } catch {
    return null
  }
}

async function collectIncognitoPublicAddresses(
  walletId: string,
  accountId: string
): Promise<{ readonly addresses: readonly string[]; readonly complete: boolean }> {
  let snapshot: Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>
  try {
    snapshot = await readActiveStorageV2Snapshot(storageRepository)
  } catch {
    return { addresses: [], complete: false }
  }
  if (!snapshot) return { addresses: [], complete: false }
  const keyDomain = snapshot.keyDomains.find(item => item.id === walletId)
  const account = snapshot.accounts.find(
    item => item.keyDomainId === walletId && item.id === accountId
  )
  if (!keyDomain || !account) return { addresses: [], complete: false }

  const addresses: string[] = []
  let complete = true
  const keyDomainId = parseKeyDomainId(walletId)
  if (supportsEvmPrivateExecution(keyDomain.source)) {
    const address = await derivedAddress(async () => {
      const derived = await evmPeaDerivation.deriveGlobalPea(keyDomainId, account.accountIndex)
      return derived.address
    })
    if (address) addresses.push(address)
    else complete = false
  }
  const nearSource =
    keyDomain.source.kind === 'private-key'
      ? {
          kind: 'private-key' as const,
          chainFamily: keyDomain.source.chainFamily,
          accountIndex: account.accountIndex
        }
      : { kind: keyDomain.source.kind }
  if (supportsNearPrivateExecution(nearSource)) {
    const address = await derivedAddress(async () => {
      const derived = await nearPeaDerivation.deriveNearPea(keyDomainId, account.accountIndex)
      return derived.address
    })
    if (address) addresses.push(address)
    else complete = false
  }
  return { addresses, complete: complete && addresses.length > 0 }
}

export function clearIncognitoSetupRetention(): Promise<void> {
  rememberedScopes.clear()
  return retention.clear()
}

export async function rememberAccountIncognitoSetup(scope: DAppExecutionModeScope): Promise<void> {
  const key = scopeKey(scope)
  if (scope.network !== DEFAULT_NETWORK || rememberedScopes.has(key)) return
  try {
    const derived = await collectIncognitoPublicAddresses(scope.keyDomainId, scope.accountId)
    if (derived.addresses.length === 0) return
    await retention.remember(scope.network, derived.addresses)
    if (derived.complete) rememberedScopes.add(key)
  } catch (error) {
    console.warn(
      '[Background] Incognito setup fingerprint could not be saved:',
      error instanceof Error ? error.message : 'UnknownError'
    )
  }
}

export async function restoreAccountIncognitoSetup(
  scope: DAppExecutionModeScope
): Promise<boolean> {
  if (scope.network !== DEFAULT_NETWORK) return false
  try {
    const derived = await collectIncognitoPublicAddresses(scope.keyDomainId, scope.accountId)
    const restored = await restoreRetainedIncognitoSetup({
      scope,
      addresses: derived.addresses,
      retention,
      completePrivateSetup: retained => dappExecutionModeCoordinator.completePrivateSetup(retained)
    })
    if (restored && derived.complete) rememberedScopes.add(scopeKey(scope))
    return restored
  } catch (error) {
    console.warn(
      '[Background] Incognito setup could not be restored:',
      error instanceof Error ? error.message : 'UnknownError'
    )
    return false
  }
}
