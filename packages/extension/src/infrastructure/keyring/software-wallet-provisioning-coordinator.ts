import { parseAccountId, parseAccountIndex } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import type { WalletItem } from '@/types/wallet'
import {
  parseV1EncryptedCredentialEnvelope,
  type V1EncryptedCredentialEnvelope
} from './migration/v1-credential-envelope'
import {
  assertChainProfile,
  SoftwareWalletInventoryWriter,
  type SoftwareChainProfile,
  type SoftwareInventoryOptions,
  type SoftwareInventoryResult,
  type SoftwareInventoryWallet
} from './software-wallet-inventory'

export interface SoftwareWalletProvisioningInput {
  readonly wallet: WalletItem
  readonly envelope: V1EncryptedCredentialEnvelope
  readonly password: string
  readonly chains: SoftwareChainProfile
}

export class SoftwareWalletProvisioningCoordinator {
  private readonly writer: SoftwareWalletInventoryWriter

  constructor(options: SoftwareInventoryOptions) {
    this.writer = new SoftwareWalletInventoryWriter(options)
  }

  async provision(input: SoftwareWalletProvisioningInput): Promise<SoftwareInventoryResult> {
    const { wallet, password, chains } = input
    if (wallet.keySource !== undefined && wallet.keySource !== 'software') {
      throw new Error('Software provisioning requires a software Wallet')
    }
    assertChainProfile(chains)
    const keyDomainId = parseKeyDomainId(wallet.id)
    const accountId = parseAccountId(wallet.accounts[0]?.id)
    const envelope = parseV1EncryptedCredentialEnvelope(input.envelope)
    const { source, pending } = await this.writer.load('create')
    const domain = source?.keyDomains.find(item => item.id === keyDomainId)
    const existingCredentialSet = domain ? await this.writer.activeCredential(domain) : undefined
    const stored = new Map(source?.accounts.map(account => [account.id, account]))
    const indexes = new Set(
      source?.accounts
        .filter(account => account.keyDomainId === keyDomainId)
        .map(account => account.accountIndex)
    )
    const newAccounts = wallet.accounts.flatMap(account => {
      const id = parseAccountId(account.id)
      const accountIndex = parseAccountIndex(account.derivationIndex)
      const existing = stored.get(id)
      if (existing?.keyDomainId === keyDomainId && existing.accountIndex === accountIndex) return []
      if (existing || indexes.has(accountIndex)) {
        throw new Error('Software Account id and derivation index conflict')
      }
      const { transparent, shielded, fullUnified, transparentAddressIndex } =
        account.networkAddresses?.[chains.zcashNetwork] ?? account.addresses
      return [
        {
          id,
          accountIndex,
          displayName: account.name,
          createdAt: wallet.createdAt,
          addresses: {
            transparent,
            shielded,
            ...(fullUnified === undefined ? {} : { fullUnified }),
            ...(transparentAddressIndex === undefined ? {} : { transparentAddressIndex })
          }
        }
      ]
    })
    const delta: SoftwareInventoryWallet = {
      id: keyDomainId,
      displayName: wallet.name,
      createdAt: wallet.createdAt,
      accounts: newAccounts
    }
    const targetVault = await this.writer.boundVault(
      keyDomainId,
      envelope,
      password,
      pending,
      existingCredentialSet
    )
    if (source && !newAccounts.length) {
      return {
        status: 'already-synchronized',
        generationId: source.manifest.generationId,
        provisionedKeyDomainIds: [],
        addedAccountIds: []
      }
    }
    const activeAccount = source?.manifest.activeAccount ?? { keyDomainId, accountId }
    const prepared = newAccounts.length
      ? [
          {
            wallet: delta,
            envelope,
            existingCredentialSet,
            newAccounts,
            result: await this.writer.derive({
              wallet: delta,
              envelope,
              password,
              chains,
              targetVault
            })
          }
        ]
      : []
    return this.writer.write({
      source,
      pending,
      operation: 'create',
      entityNamespace: 'software',
      prepared,
      password,
      canonicalSource: JSON.stringify({
        schema: 'software-wallet-v2',
        sourceGenerationId: source?.manifest.generationId,
        wallet: delta,
        envelope,
        chains,
        activeAccount
      }),
      createdAt: Math.max(wallet.createdAt, source?.manifest.verifiedAt ?? 0),
      activeAccount
    })
  }
}
