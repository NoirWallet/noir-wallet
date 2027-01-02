import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import { reconcileActiveHardwareCredentials } from './hardware-credential-reconciliation'
import {
  RetainedV1InventoryCoordinator,
  type RetainedV1InventoryResult
} from './retained-v1-inventory-coordinator'
import {
  softwareWallets,
  type CompatibilityInventoryPort,
  type RetainedV1InventoryInput
} from './retained-v1-inventory-support'

export interface RetainedV1ReconciliationCoordinatorOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly compatibilityWorker?: CompatibilityInventoryPort
  readonly now?: () => number
}

export interface RetainedV1ReconciliationResult {
  readonly status: 'synchronized' | 'already-synchronized'
  readonly generationId: string
  readonly inventory: RetainedV1InventoryResult
}

export class RetainedV1ReconciliationCoordinator {
  private readonly credentialRepository: CredentialRepository
  private readonly storageRepository: StorageV2Repository
  private readonly inventory: RetainedV1InventoryCoordinator
  private inFlight: Promise<RetainedV1ReconciliationResult> | null = null

  constructor(options: RetainedV1ReconciliationCoordinatorOptions) {
    this.credentialRepository = options.credentialRepository
    this.storageRepository = options.storageRepository
    this.inventory = new RetainedV1InventoryCoordinator(options)
  }

  synchronize(input: RetainedV1InventoryInput): Promise<RetainedV1ReconciliationResult> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.run(input).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async run(input: RetainedV1InventoryInput): Promise<RetainedV1ReconciliationResult> {
    softwareWallets(input.discovery)
    if (input.discovery.wallets.some(wallet => wallet.accounts.length === 0))
      throw new Error('V1 reconciliation cannot include a Wallet without Accounts')
    const source = await readActiveStorageV2Snapshot(this.storageRepository)
    if (!source) throw new Error('Storage V2 is not active')
    await reconcileActiveHardwareCredentials(
      this.credentialRepository,
      source,
      input.discovery,
      input.credentialEnvelopes,
      input.password
    )
    const inventory = await this.inventory.synchronize(input)
    return Object.freeze({
      status: inventory.status,
      generationId: inventory.generationId,
      inventory
    })
  }
}
