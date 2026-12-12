import type { AssetRegistry, ChainRegistry } from '@/core/chains/registry'
import {
  createDetectedEvmAssetRecord,
  type DetectedEvmAssetRecord
} from '@/core/chains/user-assets'
import { readErc20Metadata } from '@/infrastructure/chains/evm/evm-erc20-metadata-reader'
import type { EvmContractRpc } from '@/infrastructure/chains/evm/evm-rpc-client'
import type { ChromeDetectedEvmAssetCatalogRepository } from '@/infrastructure/chains/evm/chrome-detected-evm-asset-catalog'
import type {
  DetectedEvmTokenCandidate,
  EvmTokenDiscoverySource
} from '@/infrastructure/chains/evm/evm-token-discovery-client'
import type { EvmTokenDiscoverySchedule } from '@/infrastructure/chains/evm/evm-token-discovery-schedule'

const METADATA_CONCURRENCY = 3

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
      readonly resolveRpc: (chainId: string) => EvmContractRpc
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
    const uniqueCandidates = [
      ...new Map(candidates.map(item => [item.assetId, item])).values()
    ].filter(candidate => !this.options.bundledAssets?.inspect(candidate.assetId))
    if (uniqueCandidates.length === 0) return false
    const filtered = this.options.filterCandidates
      ? await this.options.filterCandidates(uniqueCandidates)
      : { candidates: uniqueCandidates, visibilityChanged: false }
    const eligible = filtered.candidates
    if (eligible.length === 0) return filtered.visibilityChanged
    const existing = new Map(
      (await this.options.repository.list()).map(asset => [asset.assetId, asset])
    )
    const records: DetectedEvmAssetRecord[] = []
    let nextIndex = 0
    const worker = async () => {
      while (nextIndex < eligible.length) {
        const candidate = eligible[nextIndex++]
        const previous = existing.get(candidate.assetId)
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
          const metadata = await readErc20Metadata(
            this.options.resolveRpc(candidate.chainId),
            candidate.contractAddress
          )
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
    const catalogChanged = records.length > 0 && (await this.options.repository.upsert(records))
    return catalogChanged || filtered.visibilityChanged
  }
}
