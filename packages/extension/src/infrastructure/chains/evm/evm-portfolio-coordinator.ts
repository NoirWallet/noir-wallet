import { chainAccountsEqual } from '@/core/accounts/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { AssetRegistry, ChainRegistry } from '@/core/chains/registry'
import { parseChainId } from '@/core/chains/registry'
import {
  buildPortfolioReadModel,
  type PortfolioReadModel,
  type PortfolioSourceSnapshot
} from '@/core/portfolio'
import { DedupPromise } from '@/lib/async-utils'
import type { PortfolioCacheRepository } from '@/core/portfolio/portfolio-cache-repository'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import {
  findEvmIdentityContext,
  privateIdentityKind,
  resolveIdentity,
  type EvmIdentityContext,
  type EvmIdentityReaders
} from './evm-account-identity'
import { completePublicOnlyEvmBalance, readEvmPortfolioSource } from './evm-balance-reader'
import type { EvmBalanceRpc, EvmContractRpc } from './evm-rpc-client'

export type EvmPortfolioStorageRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

export interface EvmPortfolioCoordinatorOptions extends EvmIdentityReaders {
  readonly storageRepository: EvmPortfolioStorageRepository
  readonly cacheRepository: PortfolioCacheRepository
  readonly chainId: string
  readonly chains: ChainRegistry
  readonly assets: AssetRegistry
  readonly rpc: EvmBalanceRpc
  readonly resolvePreferredBalanceRpc?: () => EvmContractRpc | undefined
  readonly canCommit?: () => boolean | Promise<boolean>
  readonly now?: () => number
}

export type ActiveEvmPortfolioContext = EvmIdentityContext

export interface ActiveEvmPortfolioSource extends ActiveEvmPortfolioContext {
  readonly source: PortfolioSourceSnapshot
  readonly blockHeight?: number
}

export async function loadActiveEvmPortfolioContext(
  storageRepository: EvmPortfolioStorageRepository,
  chainIdValue: string
): Promise<ActiveEvmPortfolioContext | null> {
  const chainId = parseChainId(chainIdValue).id
  if (!chainId.startsWith('eip155:')) {
    throw new Error('Active EVM context requires an EVM chain ID')
  }
  const snapshot = await readActiveStorageV2Snapshot(storageRepository)
  const active = snapshot?.manifest.activeAccount
  return snapshot && active ? findEvmIdentityContext(snapshot, active, new Set([chainId])) : null
}

function publicOnlySource(source: PortfolioSourceSnapshot): PortfolioSourceSnapshot {
  const balances = source.balances.map(balance => {
    const { mainRaw } = balance
    if (mainRaw === undefined || balance.privateRaw === '0') {
      return completePublicOnlyEvmBalance(balance)
    }
    return Object.freeze({
      ...balance,
      totalRaw: mainRaw,
      spendableRaw: mainRaw,
      availableRaw: mainRaw,
      privateRaw: '0'
    })
  })
  return Object.freeze({ ...source, balances: Object.freeze(balances) })
}

function preserveCachedBalances(
  refreshed: PortfolioSourceSnapshot,
  cached: PortfolioSourceSnapshot | undefined
): PortfolioSourceSnapshot {
  if (refreshed.status !== 'error' || !cached) return refreshed
  const refreshedAssetIds = new Set(refreshed.balances.map(balance => balance.assetId))
  const cachedFallbacks = cached.balances.filter(balance => !refreshedAssetIds.has(balance.assetId))
  if (cachedFallbacks.length === 0) return refreshed
  return Object.freeze({
    ...refreshed,
    balances: Object.freeze([...refreshed.balances, ...cachedFallbacks])
  })
}

export class EvmPortfolioCoordinator {
  private readonly options: EvmPortfolioCoordinatorOptions
  private readonly refreshes = new Map<string, DedupPromise<ActiveEvmPortfolioSource | null>>()

  constructor(options: EvmPortfolioCoordinatorOptions) {
    const chain = options.chains.resolve(options.chainId)
    if (chain.family !== 'evm') throw new Error('EVM Portfolio coordinator requires an EVM chain')
    if (options.assets.list(chain.id).length === 0) {
      throw new Error('EVM Portfolio coordinator requires a bundled asset inventory')
    }
    this.options = { ...options, chainId: chain.id }
  }

  async readCachedActive(): Promise<PortfolioReadModel | null> {
    const active = await this.readCachedActiveSource()
    return active ? this.buildReadModel(active) : null
  }

  async readCachedActiveSource(): Promise<ActiveEvmPortfolioSource | null> {
    const context = await this.loadActiveContext()
    if (!context) return null
    const cached = await this.options.cacheRepository.getForActiveChainAccount(
      context.generationId,
      context.chainAccount
    )
    const hasPrivateBalance = cached?.source.balances.some(
      balance => balance.privateRaw !== undefined && balance.privateRaw !== '0'
    )
    const source = cached
      ? this.requiresPrivateBalanceRefresh(context, cached.source)
        ? {
            ...cached.source,
            status: cached.source.status === 'ready' ? ('loading' as const) : cached.source.status,
            balances: Object.freeze([])
          }
        : privateIdentityKind(context.keyDomainSource) === 'derived' ||
            (hasPrivateBalance && (await this.privateAddress(context)))
          ? cached.source
          : publicOnlySource(cached.source)
      : {
          chainAccount: context.chainAccount,
          status: 'loading' as const,
          balances: Object.freeze([])
        }
    return Object.freeze({ ...context, source })
  }

  async refreshActive(): Promise<PortfolioReadModel | null> {
    const active = await this.refreshActiveSource()
    return active ? this.buildReadModel(active) : null
  }

  async refreshActiveSource(trackBlockHeight = false): Promise<ActiveEvmPortfolioSource | null> {
    const context = await this.loadActiveContext()
    if (!context) return null
    const key = JSON.stringify([context.generationId, context.chainAccount.id])
    const gate = this.refreshes.get(key) ?? new DedupPromise<ActiveEvmPortfolioSource | null>()
    this.refreshes.set(key, gate)
    return gate
      .run(() => this.refresh(context, trackBlockHeight))
      .finally(() => {
        if (!gate.isPending) this.refreshes.delete(key)
      })
  }

  private async loadActiveContext(): Promise<ActiveEvmPortfolioContext | null> {
    return loadActiveEvmPortfolioContext(this.options.storageRepository, this.options.chainId)
  }

  private async privateAddress(context: ActiveEvmPortfolioContext) {
    try {
      const resolved = await resolveIdentity(context, 'private', this.options)
      return resolved === null ? null : resolved?.identity.value
    } catch (error) {
      if (privateIdentityKind(context.keyDomainSource) === 'bound') return null
      throw error
    }
  }

  private buildReadModel(active: ActiveEvmPortfolioSource): PortfolioReadModel {
    return buildPortfolioReadModel(
      {
        keyDomainId: active.chainAccount.scope.keyDomainId,
        accountId: active.chainAccount.scope.accountId
      },
      [active.source],
      this.options.chains,
      this.options.assets
    )
  }

  private async refresh(
    context: ActiveEvmPortfolioContext,
    trackBlockHeight: boolean
  ): Promise<ActiveEvmPortfolioSource | null> {
    const previous = await this.options.cacheRepository.getForActiveChainAccount(
      context.generationId,
      context.chainAccount
    )
    const refreshedAt = Math.max((this.options.now ?? Date.now)(), (previous?.cachedAt ?? -1) + 1)
    if (!Number.isSafeInteger(refreshedAt) || refreshedAt < 0) {
      throw new Error('Invalid EVM Portfolio refresh timestamp')
    }
    const requiresBinding = privateIdentityKind(context.keyDomainSource) === 'bound'
    const address = await this.privateAddress(context)
    const privateAddress = requiresBinding ? (address ?? undefined) : address
    const publicOnly = privateIdentityKind(context.keyDomainSource) !== 'derived' && !privateAddress
    let blockHeight: number | undefined
    const refreshedSource =
      privateAddress === null
        ? Object.freeze({
            chainAccount: context.chainAccount,
            status: 'error' as const,
            balances: Object.freeze([]),
            errorCode: 'unknown' as const
          })
        : await readEvmPortfolioSource({
            chainId: context.chainAccount.scope.chainId,
            chainAccount: context.chainAccount,
            assets: this.options.assets,
            rpc: this.options.rpc,
            preferredBalanceRpc: this.options.resolvePreferredBalanceRpc?.(),
            publicOnly,
            onBlockHeight: trackBlockHeight
              ? height => {
                  blockHeight = height
                }
              : undefined,
            ...(privateAddress === undefined ? {} : { privateAddress }),
            now: () => refreshedAt
          })
    const cached =
      refreshedSource.status === 'error'
        ? await this.options.cacheRepository.getForActiveChainAccount(
            context.generationId,
            context.chainAccount
          )
        : null
    const source = preserveCachedBalances(
      refreshedSource,
      cached && publicOnly ? publicOnlySource(cached.source) : cached?.source
    )
    if (this.options.canCommit && !(await this.options.canCommit())) return null
    const pointerBeforeWrite = await this.options.storageRepository.getActivePointer()
    if (pointerBeforeWrite?.generationId !== context.generationId) return null
    const activeBeforeWrite = await this.loadActiveContext()
    if (
      !activeBeforeWrite ||
      activeBeforeWrite.generationId !== context.generationId ||
      !chainAccountsEqual(activeBeforeWrite.chainAccount, context.chainAccount) ||
      (requiresBinding &&
        address !== null &&
        (await this.privateAddress(activeBeforeWrite)) !== address)
    ) {
      return null
    }
    if (this.options.canCommit && !(await this.options.canCommit())) return null
    if (requiresBinding && address === null) return Object.freeze({ ...context, source })
    await this.options.cacheRepository.put({
      generationId: context.generationId,
      cachedAt: refreshedAt,
      source
    })
    const stored = await this.options.cacheRepository.get(
      context.generationId,
      context.chainAccount.id
    )
    if (!stored || !chainAccountsEqual(stored.source.chainAccount, context.chainAccount)) {
      throw new Error('Refreshed Portfolio cache does not match active ChainAccount')
    }
    const pointerAfterWrite = await this.options.storageRepository.getActivePointer()
    if (pointerAfterWrite?.generationId !== context.generationId) return null
    const activeAfterWrite = await this.loadActiveContext()
    if (
      !activeAfterWrite ||
      activeAfterWrite.generationId !== context.generationId ||
      !chainAccountsEqual(activeAfterWrite.chainAccount, context.chainAccount)
    ) {
      return null
    }
    return Object.freeze({ ...context, source: stored.source, blockHeight })
  }

  private requiresPrivateBalanceRefresh(
    context: ActiveEvmPortfolioContext,
    source: PortfolioSourceSnapshot
  ): boolean {
    return (
      privateIdentityKind(context.keyDomainSource) === 'derived' &&
      this.options.resolvePrivateExecutionAddress !== undefined &&
      source.balances.some(
        balance => balance.mainRaw === undefined || balance.privateRaw === undefined
      )
    )
  }
}
