import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { V1DiscoveredAccount } from '@/infrastructure/persistence/migrations'
import type { CredentialSetRecord } from '@/core/keyring/ports/credential-repository-types'
import {
  SoftwareWalletInventoryWriter,
  assertChainProfile,
  findResultAccount,
  type PreparedInventoryWallet
} from '../software-wallet-inventory'
import { parseV1EncryptedCredentialEnvelope } from './v1-credential-envelope'
import {
  applyInventoryNames,
  assertExistingAccountAnchors,
  canonicalInventorySource,
  inventoryAlreadyMatches,
  inventoryTimestamp,
  softwareWallets,
  type RetainedV1InventoryCoordinatorOptions,
  type RetainedV1InventoryInput,
  type RetainedV1InventoryResult
} from './retained-v1-inventory-support'

export type {
  RetainedV1InventoryCoordinatorOptions,
  RetainedV1InventoryInput,
  RetainedV1InventoryResult
} from './retained-v1-inventory-support'

export class RetainedV1InventoryCoordinator {
  private readonly writer: SoftwareWalletInventoryWriter
  private inFlight: Promise<RetainedV1InventoryResult> | null = null

  constructor(options: RetainedV1InventoryCoordinatorOptions) {
    this.writer = new SoftwareWalletInventoryWriter(options)
  }

  synchronize(input: RetainedV1InventoryInput): Promise<RetainedV1InventoryResult> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.run(input).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async run(input: RetainedV1InventoryInput): Promise<RetainedV1InventoryResult> {
    const wallets = softwareWallets(input.discovery)
    assertChainProfile(input.chains)
    const { source, pending } = await this.writer.load('migrate')
    if (!source) throw new Error('Storage V2 is not active')

    const legacyEnvelopes = wallets.map(wallet => ({
      key: wallet.credentialStorageKey,
      value: parseV1EncryptedCredentialEnvelope(
        input.credentialEnvelopes[wallet.credentialStorageKey]
      )
    }))
    const prepared: PreparedInventoryWallet[] = []
    const sourceKeyDomains = new Map(source.keyDomains.map(keyDomain => [keyDomain.id, keyDomain]))
    const owners = new Map<string, string>(source.accounts.map(item => [item.id, item.keyDomainId]))
    for (const wallet of input.discovery.wallets) {
      for (const account of wallet.accounts) {
        if (owners.has(account.id) && owners.get(account.id) !== wallet.id)
          throw new Error('Retained V1 Account belongs to another Wallet')
        owners.set(account.id, wallet.id)
      }
    }

    for (const [index, wallet] of wallets.entries()) {
      const envelope = legacyEnvelopes[index].value
      const result = await this.writer.derive({
        wallet,
        envelope,
        password: input.password,
        chains: input.chains,
        targetVault: await this.writer.boundVault(wallet.id, envelope, input.password, pending)
      })
      const existingKeyDomain = sourceKeyDomains.get(parseKeyDomainId(wallet.id))
      let existingCredentialSet: CredentialSetRecord | undefined
      const newAccounts: V1DiscoveredAccount[] = []
      if (existingKeyDomain) {
        existingCredentialSet = await this.writer.activeCredential(existingKeyDomain)
        if (
          existingCredentialSet.manifest.source !== 'software' ||
          existingCredentialSet.manifest.mnemonicWordCount !== result.mnemonicWordCount
        ) {
          throw new Error('Retained V1 inventory mnemonic metadata mismatch')
        }
        const sourceAccounts = source.accounts.filter(account => account.keyDomainId === wallet.id)
        for (const account of wallet.accounts) {
          const byId = sourceAccounts.find(candidate => candidate.id === account.id)
          const byIndex = sourceAccounts.find(
            candidate => candidate.accountIndex === account.accountIndex
          )
          if (!byId && !byIndex) {
            findResultAccount(result, account)
            newAccounts.push(account)
            continue
          }
          if (!byId || !byIndex || byId.id !== byIndex.id) {
            throw new Error('Retained V1 Account id and derivation index conflict')
          }
          assertExistingAccountAnchors(source, wallet, account, result, input.chains)
        }
      } else {
        wallet.accounts.forEach(account => findResultAccount(result, account))
        newAccounts.push(...wallet.accounts)
      }
      prepared.push({
        wallet,
        envelope,
        result,
        ...(existingCredentialSet ? { existingCredentialSet } : {}),
        newAccounts: Object.freeze(newAccounts)
      })
    }

    if (inventoryAlreadyMatches(source, input.discovery, prepared)) {
      return Object.freeze({
        status: 'already-synchronized',
        generationId: source.manifest.generationId,
        provisionedKeyDomainIds: Object.freeze([]),
        addedAccountIds: Object.freeze([])
      })
    }

    const { currentWalletId, currentAccountId } = input.discovery
    return this.writer.write({
      source: applyInventoryNames(source, input.discovery),
      pending,
      operation: 'migrate',
      entityNamespace: 'v1-migration',
      prepared,
      password: input.password,
      canonicalSource: canonicalInventorySource(
        source,
        input.discovery,
        legacyEnvelopes,
        input.chains
      ),
      createdAt: inventoryTimestamp(source, wallets),
      activeAccount:
        currentWalletId && currentAccountId
          ? {
              keyDomainId: parseKeyDomainId(currentWalletId),
              accountId: parseAccountId(currentAccountId)
            }
          : source.manifest.activeAccount
    })
  }
}
