import type { EvmNetworkConfig } from '@/config/networks'
import type { DetectedEvmAssetRecord } from '@/core/chains/user-assets'
import { resolveSwapTokenAssetIds } from '@/core/services/intents-managed-assets'
import type { RheaSwapToken } from '@/core/services/rhea-swap/rhea-swap-model'
import { DedupPromise, InFlightRequests, SerialTaskQueue } from '@/lib/async-utils'
import { request } from '@/lib/fetch'
import type { Network } from '@/types'

const TOKEN_TRADABILITY_URL = `${__SERVICE_CONFIG__.noirApiUrl}/v1/token/tradable`
const APPROVED_TTL_MS = 24 * 60 * 60 * 1000
const REJECTED_TTL_MS = 60 * 60 * 1000
const EVM_ASSET_ID = /^eip155:[1-9]\d*\/erc20:0x[0-9a-f]{40}$/

type EvmTokenIdentity = Pick<DetectedEvmAssetRecord, 'assetId' | 'chainId' | 'contractAddress'>
type Decisions = Map<string, { readonly approved: boolean; readonly checkedAt: number }>

function isAllowedAssetId(
  assetId: string,
  catalogAssetIds: ReadonlySet<string>,
  decisions: ReadonlyMap<string, { readonly approved: boolean }> | null
): boolean {
  return catalogAssetIds.has(assetId) || decisions?.get(assetId)?.approved === true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readApprovedTokens(value: unknown, requested: ReadonlyMap<string, ReadonlySet<string>>) {
  if (!isRecord(value) || value.code !== 0 || !isRecord(value.data)) {
    throw new Error('Invalid Token whitelist response')
  }
  const tokens = value.data.tokens
  if (!isRecord(tokens) || Object.keys(tokens).length !== requested.size) {
    throw new Error('Invalid Token whitelist response')
  }
  const approved = new Set<string>()
  for (const [chain, contracts] of Object.entries(tokens)) {
    const requestedContracts = requested.get(chain)
    if (
      !requestedContracts ||
      !Array.isArray(contracts) ||
      contracts.length > requestedContracts.size
    ) {
      throw new Error('Invalid Token whitelist response')
    }
    for (const contract of contracts) {
      const address = typeof contract === 'string' ? contract.toLowerCase() : ''
      if (!requestedContracts.has(address))
        throw new Error('Unexpected Token in whitelist response')
      const assetId = `eip155:${chain}/erc20:${address}`
      if (approved.has(assetId)) throw new Error('Duplicate Token in whitelist response')
      approved.add(assetId)
    }
  }
  return approved
}

export class TokenTradabilityService {
  private readonly storageKey: string
  private readonly load = new DedupPromise<Decisions>()
  private readonly writes = new SerialTaskQueue()
  private readonly inFlight = new InFlightRequests<ReadonlySet<string>>()
  private decisions?: Decisions

  constructor(
    private readonly network: Network,
    private readonly options: {
      readonly readCatalog: () => readonly RheaSwapToken[]
      readonly storage?: Pick<chrome.storage.StorageArea, 'get' | 'set'>
      readonly fetch?: typeof fetch
      readonly now?: () => number
    }
  ) {
    const serviceSuffix = __SERVICE_CONFIG__.environment === 'staging' ? '_staging' : ''
    this.storageKey = `token_tradability_${network}${serviceSuffix}_v1`
  }

  private get storage() {
    return this.options.storage ?? chrome.storage.local
  }

  private get now() {
    return this.options.now?.() ?? Date.now()
  }

  private async readDecisions(): Promise<Decisions> {
    if (this.decisions) return this.decisions
    return this.load.run(async () => {
      const stored: unknown = (await this.storage.get(this.storageKey))[this.storageKey]
      const decisions: Decisions = new Map()
      if (isRecord(stored)) {
        for (const [assetId, entry] of Object.entries(stored)) {
          if (
            EVM_ASSET_ID.test(assetId) &&
            isRecord(entry) &&
            typeof entry.approved === 'boolean' &&
            typeof entry.checkedAt === 'number' &&
            Number.isSafeInteger(entry.checkedAt) &&
            entry.checkedAt >= 0
          ) {
            decisions.set(assetId, { approved: entry.approved, checkedAt: entry.checkedAt })
          }
        }
      }
      this.decisions = decisions
      return decisions
    })
  }

  private resolveCatalogAssetIds(evmNetworks: readonly EvmNetworkConfig[]): ReadonlySet<string> {
    return resolveSwapTokenAssetIds(this.options.readCatalog(), this.network, evmNetworks)
  }

  async readAllowedAssetIds(input: {
    readonly evmNetworks: readonly EvmNetworkConfig[]
    readonly detectedAssets: readonly Pick<DetectedEvmAssetRecord, 'assetId'>[]
  }): Promise<ReadonlySet<string>> {
    if (this.network !== 'mainnet') return new Set()
    const decisions = await this.readDecisions().catch(() => null)
    const catalogAssetIds = this.resolveCatalogAssetIds(input.evmNetworks)
    const allowed = new Set(catalogAssetIds)
    for (const { assetId } of input.detectedAssets) {
      if (isAllowedAssetId(assetId, catalogAssetIds, decisions)) allowed.add(assetId)
    }
    return allowed
  }

  async filter<T extends EvmTokenIdentity>(
    candidates: readonly T[],
    input: {
      readonly evmNetworks: readonly EvmNetworkConfig[]
      readonly refreshCatalog?: () => Promise<void>
    }
  ): Promise<{
    readonly candidates: readonly T[]
    readonly visibilityChanged: boolean
    readonly unresolvedAssetIds?: readonly string[]
  }> {
    if (this.network !== 'mainnet' || candidates.length === 0) {
      return { candidates, visibilityChanged: false }
    }
    if (this.options.readCatalog().length === 0) await input.refreshCatalog?.().catch(() => {})
    const catalogAssetIds = this.resolveCatalogAssetIds(input.evmNetworks)
    const remaining = candidates.filter(candidate => !catalogAssetIds.has(candidate.assetId))
    const decisions = remaining.length > 0 ? await this.readDecisions().catch(() => null) : null
    const changed = decisions ? await this.recheck(remaining, decisions) : undefined
    const unresolvedAssetIds = remaining
      .filter(item => !decisions?.has(item.assetId))
      .map(item => item.assetId)
    return {
      ...(unresolvedAssetIds.length && { unresolvedAssetIds }),
      candidates: candidates.filter(({ assetId }) =>
        isAllowedAssetId(assetId, catalogAssetIds, decisions)
      ),
      visibilityChanged: remaining.some(({ assetId }) => changed?.has(assetId) === true)
    }
  }

  private async recheck(candidates: readonly EvmTokenIdentity[], decisions: Decisions) {
    const now = this.now
    const unchecked = new Map<string, EvmTokenIdentity>()
    const checks = new Set<Promise<ReadonlySet<string>>>()
    for (const candidate of candidates) {
      const { assetId } = candidate
      const pending = this.inFlight.get(assetId)
      if (pending) {
        checks.add(pending)
        continue
      }
      const decision = decisions.get(assetId)
      const ttl = decision?.approved ? APPROVED_TTL_MS : REJECTED_TTL_MS
      if (decision && now >= decision.checkedAt && now - decision.checkedAt < ttl) continue
      unchecked.set(assetId, candidate)
    }
    if (unchecked.size > 0) {
      checks.add(
        this.inFlight.start([...unchecked.keys()], () =>
          this.refresh([...unchecked.values()], decisions).catch(() => new Set<string>())
        )
      )
    }
    return new Set((await Promise.all(checks)).flatMap(ids => [...ids]))
  }

  private async refresh(candidates: readonly EvmTokenIdentity[], decisions: Decisions) {
    const requested = new Map<string, Set<string>>()
    for (const { chainId, contractAddress } of candidates) {
      const chain = chainId.slice('eip155:'.length)
      const contracts = requested.get(chain) ?? new Set<string>()
      contracts.add(contractAddress)
      requested.set(chain, contracts)
    }
    const tokens = Object.fromEntries(
      [...requested].map(([chain, contracts]) => [chain, [...contracts]])
    )
    const response = await request(TOKEN_TRADABILITY_URL, {
      json: { tokens },
      timeoutMs: 5_000,
      maxBytes: 64 * 1024,
      fetcher: this.options.fetch
    })
    const approved = readApprovedTokens(response, requested)
    const checkedAt = this.now
    const changed = new Set<string>()
    for (const { assetId } of candidates) {
      const isApproved = approved.has(assetId)
      if ((decisions.get(assetId)?.approved ?? false) !== isApproved) changed.add(assetId)
      decisions.set(assetId, { approved: isApproved, checkedAt })
    }
    await this.writes
      .run(async () => {
        const now = this.now
        const retained = [...decisions].filter(
          ([, entry]) => entry.approved || now - entry.checkedAt < REJECTED_TTL_MS
        )
        await this.storage.set({ [this.storageKey]: Object.fromEntries(retained) })
        for (const [assetId, entry] of decisions) {
          if (!entry.approved && now - entry.checkedAt >= REJECTED_TTL_MS) decisions.delete(assetId)
        }
      })
      .catch(() => {})
    return changed
  }
}
