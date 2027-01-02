import type {
  V1DiscoveredAccount,
  V1DiscoveredWallet,
  V1MetadataDiscovery
} from '@/infrastructure/persistence/migrations'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import {
  findResultAccount,
  type SoftwareInventoryOptions,
  type SoftwareInventoryResult,
  type PreparedInventoryWallet
} from '../software-wallet-inventory'
import type { CompatibilityWorkerResult } from './compatibility-worker-protocol'
import type { RetainedV1MigrationChainProfile } from './retained-v1-migration-coordinator'
import type { V1EncryptedCredentialEnvelope } from './v1-credential-envelope'

export type CompatibilityInventoryPort = NonNullable<
  SoftwareInventoryOptions['compatibilityWorker']
>
export type RetainedV1InventoryResult = SoftwareInventoryResult
export type RetainedV1InventoryCoordinatorOptions = SoftwareInventoryOptions

export interface RetainedV1InventoryInput {
  readonly discovery: V1MetadataDiscovery
  readonly credentialEnvelopes: Readonly<Record<string, unknown>>
  readonly password: string
  readonly chains: RetainedV1MigrationChainProfile
}

export function softwareWallets(discovery: V1MetadataDiscovery): readonly V1DiscoveredWallet[] {
  if (discovery.status !== 'ready' || discovery.wallets.length === 0) {
    throw new Error(`V1 inventory metadata is not ready: ${discovery.status}`)
  }
  const wallets = discovery.wallets.filter(wallet => wallet.keySource === 'software')
  if (wallets.length === 0) {
    throw new Error('V1 inventory synchronization requires a software Wallet Set')
  }
  return Object.freeze(wallets)
}

export function assertExistingAccountAnchors(
  snapshot: StorageV2Snapshot,
  wallet: V1DiscoveredWallet,
  account: V1DiscoveredAccount,
  result: CompatibilityWorkerResult,
  chains: RetainedV1MigrationChainProfile
): void {
  const storedAccount = snapshot.accounts.find(
    item => item.keyDomainId === wallet.id && item.id === account.id
  )
  if (!storedAccount || storedAccount.accountIndex !== account.accountIndex) {
    throw new Error('Storage V2 Account identity differs from retained V1')
  }
  const derived = findResultAccount(result, account)
  for (const [engine, chainId] of [
    ['zcash', chains.zcashChainId],
    ['evm', chains.evmChainId],
    ['bitcoin', chains.bitcoinChainId]
  ] as const) {
    const stored = snapshot.chainAccounts.find(
      item => item.scope.accountId === storedAccount.id && item.scope.chainId === chainId
    )
    const actual = derived[engine]
    if (
      !stored ||
      actual.chainId !== chainId ||
      actual.identity !== stored.identity.value ||
      actual.derivationPath !== stored.derivation.path
    ) {
      throw new Error(`Retained V1 inventory ${engine} anchor mismatch`)
    }
  }
}

export function inventoryTimestamp(
  snapshot: StorageV2Snapshot,
  wallets: readonly V1DiscoveredWallet[]
): number {
  return Math.max(
    snapshot.manifest.verifiedAt ?? snapshot.manifest.createdAt,
    ...wallets.flatMap(wallet => [
      wallet.createdAt,
      ...wallet.accounts.map(account => account.createdAt)
    ])
  )
}

export function canonicalInventorySource(
  source: StorageV2Snapshot,
  discovery: V1MetadataDiscovery,
  envelopes: readonly Readonly<{ key: string; value: V1EncryptedCredentialEnvelope }>[],
  chains: RetainedV1MigrationChainProfile
): string {
  return JSON.stringify({
    schema: 'retained-v1-inventory-v1',
    sourceGenerationId: source.manifest.generationId,
    discovery,
    envelopes,
    chains
  })
}

export function inventoryAlreadyMatches(
  snapshot: StorageV2Snapshot,
  discovery: V1MetadataDiscovery,
  prepared: readonly PreparedInventoryWallet[]
): boolean {
  if (
    prepared.some(
      wallet => wallet.existingCredentialSet === undefined || wallet.newAccounts.length > 0
    )
  ) {
    return false
  }
  const walletsById = new Map(discovery.wallets.map(wallet => [wallet.id, wallet]))
  if (
    snapshot.keyDomains.some(
      keyDomain =>
        walletsById.has(keyDomain.id) &&
        walletsById.get(keyDomain.id)?.displayName !== keyDomain.displayName
    )
  ) {
    return false
  }
  const accountsById = new Map(
    discovery.wallets.flatMap(wallet =>
      wallet.accounts.map(account => [account.id, account] as const)
    )
  )
  if (
    snapshot.accounts.some(
      account =>
        accountsById.has(account.id) &&
        accountsById.get(account.id)?.displayName !== account.displayName
    )
  ) {
    return false
  }
  const active = snapshot.manifest.activeAccount
  return (
    (discovery.currentWalletId === null && discovery.currentAccountId === null && !active) ||
    (active?.keyDomainId === discovery.currentWalletId &&
      active.accountId === discovery.currentAccountId)
  )
}

export function applyInventoryNames(
  source: StorageV2Snapshot,
  discovery: V1MetadataDiscovery
): StorageV2Snapshot {
  const walletNames = new Map(
    discovery.wallets.map(wallet => [wallet.id, wallet.displayName] as const)
  )
  const accountNames = new Map(
    discovery.wallets.flatMap(wallet =>
      wallet.accounts.map(account => [account.id, account.displayName] as const)
    )
  )
  return {
    ...source,
    keyDomains: source.keyDomains.map(keyDomain => ({
      ...keyDomain,
      displayName: walletNames.get(keyDomain.id) ?? keyDomain.displayName
    })),
    accounts: source.accounts.map(account => ({
      ...account,
      displayName: accountNames.get(account.id) ?? account.displayName
    }))
  }
}
