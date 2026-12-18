import type { ActivityItem } from '@/core/activity/activity-types'
import { parseAssetId, type AssetRegistry, type ChainRegistry } from '@/core/chains/registry'
import {
  createDetectedEvmAssetRecord,
  normalizeUserEvmAssetIdentity,
  type DetectedEvmAssetRecord
} from '@/core/chains/user-assets'
import { readErc20Metadata } from '@/infrastructure/chains/evm/evm-erc20-metadata-reader'
import type { EvmBalanceRpc, EvmContractRpc } from '@/infrastructure/chains/evm/evm-rpc-client'
import type { ChromeDetectedEvmAssetCatalogRepository } from '@/infrastructure/chains/evm/chrome-detected-evm-asset-catalog'
import type {
  DetectedEvmTokenCandidate,
  EvmTokenDiscoverySource
} from '@/infrastructure/chains/evm/evm-token-discovery-client'
import type { EvmTokenDiscoverySchedule } from '@/infrastructure/chains/evm/evm-token-discovery-schedule'

const METADATA_CONCURRENCY = 3
const MAX_ACTIVITY_CANDIDATES = 24

export interface EvmTokenReceipt {
  readonly chainId: string
  readonly contractAddress: string
  readonly recipient: string
}

export function newEvmTokenReceipts(
  items: readonly ActivityItem[],
  previous: readonly ActivityItem[],
  addresses: { readonly main: string; readonly privateAddress: string | null }
): EvmTokenReceipt[] {
  const seen = new Set(
    previous.filter(item => item.status === 'final' && !item.reconfirming).map(item => item.id)
  )
  const receipts: EvmTokenReceipt[] = []
  for (const item of items) {
    const owner = item.accountMode === 'private' ? addresses.privateAddress : addresses.main
    const { direction, primaryAmount, recipient } = item.snapshot ?? {}
    if (
      seen.has(item.id) ||
      item.source !== 'rpc' ||
      item.status !== 'final' ||
      item.reconfirming ||
      direction !== 'incoming' ||
      !owner ||
      recipient?.address.toLowerCase() !== owner.toLowerCase() ||
      !primaryAmount ||
      !/^[1-9]\d*$/.test(primaryAmount.amountRaw)
    )
      continue
    try {
      const asset = parseAssetId(primaryAmount.assetId)
      if (asset.namespace !== 'erc20' || asset.chainId !== recipient.chainId) continue
      receipts.push({ chainId: asset.chainId, contractAddress: asset.reference, recipient: owner })
    } catch {
      continue
    }
  }
  return receipts
}

export interface EvmTokenDiscoveryTarget {
  readonly address: string
  readonly chainIds: readonly string[]
}

export class DetectedEvmAssetCoordinator {
  private readonly now: () => number

  constructor(
    private readonly options: {
      readonly chains: ChainRegistry
      readonly repository: Pick<ChromeDetectedEvmAssetCatalogRepository, 'list' | 'upsert'>
      readonly discovery: EvmTokenDiscoverySource
      readonly schedule: EvmTokenDiscoverySchedule
      readonly resolveRpc: (
        chainId: string
      ) => EvmContractRpc & Pick<EvmBalanceRpc, 'getErc20Balance'>
      readonly resolveIconUrl?: (assetId: string) => Promise<string | undefined>
      readonly bundledAssets?: Pick<AssetRegistry, 'inspect'>
      readonly filterCandidates?: (candidates: readonly DetectedEvmTokenCandidate[]) => Promise<{
        readonly candidates: readonly DetectedEvmTokenCandidate[]
        readonly visibilityChanged: boolean
      }>
      readonly now?: () => number
    }
  ) {
    this.now = options.now ?? Date.now
  }

  async list(): Promise<readonly DetectedEvmAssetRecord[]> {
    return this.options.repository.list()
  }

  async refresh(
    targets: readonly EvmTokenDiscoveryTarget[],
    options: { readonly force?: boolean } = {}
  ): Promise<boolean> {
    if (!this.options.discovery.available || targets.length === 0) return false
    const now = this.now()
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid Token discovery clock')
    const candidates = (
      await Promise.all(
        targets.map(target =>
          this.options.schedule.run(
            target.address,
            target.chainIds,
            now,
            options.force === true,
            (address, chainIds) => this.options.discovery.discover(address, chainIds)
          )
        )
      )
    ).flat()
    const unique = [...new Map(candidates.map(item => [item.assetId, item])).values()]
    return this.ingest(
      unique.filter(item => !this.options.bundledAssets?.inspect(item.assetId)),
      now
    )
  }

  async refreshFromActivity(
    receipts: readonly EvmTokenReceipt[],
    known: ReadonlySet<string>,
    isCurrent: () => Promise<boolean>
  ): Promise<boolean> {
    const detected = new Set((await this.list()).map(record => record.assetId))
    const recipients = new Map<string, Set<string>>()
    const candidates: DetectedEvmTokenCandidate[] = []
    for (const receipt of receipts) {
      try {
        const candidate = normalizeUserEvmAssetIdentity(this.options.chains, receipt)
        if (
          known.has(candidate.assetId) ||
          detected.has(candidate.assetId) ||
          this.options.bundledAssets?.inspect(candidate.assetId)
        )
          continue
        let owners = recipients.get(candidate.assetId)
        if (!owners) {
          if (candidates.length >= MAX_ACTIVITY_CANDIDATES) continue
          owners = new Set<string>()
          recipients.set(candidate.assetId, owners)
          candidates.push(candidate)
        }
        owners.add(receipt.recipient)
      } catch {
        continue
      }
    }
    return this.ingest(candidates, this.now(), { recipients, isCurrent })
  }

  private async ingest(
    candidates: readonly DetectedEvmTokenCandidate[],
    now: number,
    activity?: {
      readonly recipients: ReadonlyMap<string, ReadonlySet<string>>
      readonly isCurrent: () => Promise<boolean>
    }
  ): Promise<boolean> {
    if (candidates.length === 0) return false
    const filtered = this.options.filterCandidates
      ? await this.options.filterCandidates(candidates)
      : { candidates, visibilityChanged: false }
    const eligible = filtered.candidates
    const visibilityChanged = !activity && filtered.visibilityChanged
    if (eligible.length === 0) return visibilityChanged
    const existing = activity
      ? undefined
      : new Map((await this.list()).map(asset => [asset.assetId, asset]))
    const records: DetectedEvmAssetRecord[] = []
    let nextIndex = 0
    const worker = async () => {
      while (nextIndex < eligible.length) {
        const candidate = eligible[nextIndex++]
        const previous = existing?.get(candidate.assetId)
        if (previous) {
          const iconUrl =
            candidate.iconUrl ??
            previous.metadata.iconUrl ??
            (await this.options.resolveIconUrl?.(candidate.assetId).catch(() => undefined))
          records.push(
            createDetectedEvmAssetRecord(this.options.chains, {
              ...previous,
              metadata:
                iconUrl && iconUrl !== previous.metadata.iconUrl
                  ? { ...previous.metadata, iconUrl }
                  : previous.metadata,
              lastSeenAt: now
            })
          )
          continue
        }
        try {
          const rpc = this.options.resolveRpc(candidate.chainId)
          const metadata = await readErc20Metadata(rpc, candidate.contractAddress)
          if (activity) {
            let held = false
            for (const owner of activity.recipients.get(candidate.assetId) ?? []) {
              const balance = await rpc.getErc20Balance(candidate.contractAddress, owner)
              if (BigInt(balance) > 0n) {
                held = true
                break
              }
            }
            if (!held) continue
          }
          const iconUrl =
            candidate.iconUrl ??
            (await this.options.resolveIconUrl?.(candidate.assetId).catch(() => undefined))
          records.push(
            createDetectedEvmAssetRecord(this.options.chains, {
              ...candidate,
              metadata: {
                ...metadata,
                ...(iconUrl ? { iconUrl } : {})
              },
              detectedAt: now,
              lastSeenAt: now
            })
          )
        } catch {
          // Invalid or non-standard contracts remain outside the spendable wallet registry.
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(METADATA_CONCURRENCY, eligible.length) }, () => worker())
    )
    if (!records.length) return visibilityChanged
    if (activity && !(await activity.isCurrent())) return false
    return (await this.options.repository.upsert(records)) || visibilityChanged
  }
}
