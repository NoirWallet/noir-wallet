import { mapWithConcurrency } from '@/lib/async-utils'
import { loadActiveReceiveWalletSet } from '@/core/accounts/application/active-wallet-set'
import { chainAccountsEqual, type AccountId } from '@/core/accounts/domain'
import type { AddressGatedChainRegistry, AssetRegistry } from '@/core/chains/registry'
import type { KeyDomainId } from '@/core/keyring/domain'
import {
  buildPortfolioReadModel,
  type PortfolioChainView,
  type PortfolioReadModel,
  type PortfolioSourceSnapshot
} from '@/core/portfolio'
import type { StorageV2GenerationId, StorageV2ReadRepository } from '@/ports/repositories'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'

type UnifiedPortfolioStorageRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

const PORTFOLIO_SOURCE_CONCURRENCY = 8

interface ReaderRefreshOptions {
  readonly awaitBitcoin?: boolean
  readonly requireNewBitcoinScan?: boolean
  readonly trackBlockHeight?: (chainId: string) => boolean
}

interface PortfolioRefreshOptions extends ReaderRefreshOptions {
  readonly claimChainRefresh?: (chainId: string) => boolean
  readonly onChainRefreshed?: (
    chainId: string,
    chain?: PortfolioChainView,
    blockHeight?: number
  ) => void
}

export interface ActivePortfolioSource {
  readonly generationId: StorageV2GenerationId
  readonly chainAccount: PortfolioSourceSnapshot['chainAccount']
  readonly source: PortfolioSourceSnapshot
  readonly blockHeight?: number
}

export interface PortfolioSourceReader {
  readonly readCachedActiveSource: (
    context: Pick<ActivePortfolioSource, 'generationId' | 'chainAccount'>
  ) => Promise<ActivePortfolioSource | null>
  readonly refreshActiveSource?: (
    options: ReaderRefreshOptions
  ) => Promise<ActivePortfolioSource | null>
  readonly reportError?: (error: unknown, chainId: string) => void
}

export interface PortfolioSourceRegistration {
  readonly chainId: string
  readonly reader: PortfolioSourceReader
}

export interface UnifiedPortfolioCoordinatorOptions {
  readonly storageRepository: UnifiedPortfolioStorageRepository
  readonly chains: AddressGatedChainRegistry
  readonly assets: AssetRegistry
  readonly isNetworkEnabled?: (
    scope: {
      readonly keyDomainId: KeyDomainId
      readonly accountId: AccountId
    },
    family: AccountNetworkFamily,
    chainId: string
  ) => boolean | Promise<boolean>
  readonly readers: readonly PortfolioSourceRegistration[]
}

export const PORTFOLIO_COORDINATOR_STAGES = Object.freeze(['active-wallet', 'read-model'] as const)

export type PortfolioCoordinatorStage = (typeof PORTFOLIO_COORDINATOR_STAGES)[number]

export class PortfolioCoordinatorError extends Error {
  readonly stage: PortfolioCoordinatorStage
  readonly cause: unknown

  constructor(stage: PortfolioCoordinatorStage, cause: unknown) {
    super(`Portfolio ${stage} operation failed`)
    this.name = 'PortfolioCoordinatorError'
    this.stage = stage
    this.cause = cause
  }
}

async function atStage<T>(
  stage: PortfolioCoordinatorStage,
  operation: () => T | Promise<T>
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof PortfolioCoordinatorError) throw error
    throw new PortfolioCoordinatorError(stage, error)
  }
}

function sameActiveScope(
  source: ActivePortfolioSource,
  generationId: StorageV2GenerationId,
  keyDomainId: KeyDomainId,
  accountId: AccountId
): boolean {
  return (
    source.generationId === generationId &&
    source.chainAccount.scope.keyDomainId === keyDomainId &&
    source.chainAccount.scope.accountId === accountId
  )
}

function failedSource(
  chainAccount: PortfolioSourceSnapshot['chainAccount'],
  error: unknown,
  reader?: PortfolioSourceReader
): PortfolioSourceSnapshot {
  if (reader?.reportError) reader.reportError(error, chainAccount.scope.chainId)
  else console.error('[Portfolio] Source unavailable:', chainAccount.scope.chainId, error)
  return Object.freeze({
    chainAccount,
    balances: Object.freeze([]),
    status: 'error',
    errorCode: 'unknown'
  })
}

export class UnifiedPortfolioCoordinator {
  private readonly options: UnifiedPortfolioCoordinatorOptions
  private readonly readers = new Map<string, PortfolioSourceReader | null>()

  constructor(options: UnifiedPortfolioCoordinatorOptions) {
    this.options = options
    for (const { chainId, reader } of options.readers) {
      this.readers.set(chainId, this.readers.has(chainId) ? null : reader)
    }
  }

  readCachedActive(): Promise<PortfolioReadModel | null> {
    return this.readActive('read')
  }

  refreshActive(
    chainIds?: readonly string[],
    options: PortfolioRefreshOptions = {}
  ): Promise<PortfolioReadModel | null> {
    return this.readActive('refresh', chainIds, options)
  }

  private async readActive(
    action: 'read' | 'refresh',
    chainIds?: readonly string[],
    options: PortfolioRefreshOptions = {}
  ): Promise<PortfolioReadModel | null> {
    const active = await atStage('active-wallet', () =>
      loadActiveReceiveWalletSet({
        repository: this.options.storageRepository,
        chainRegistry: this.options.chains
      })
    )
    if (!active?.activeAccount) return null

    const scope = Object.freeze({
      keyDomainId: active.activeAccount.keyDomainId,
      accountId: active.activeAccount.id
    })
    const isSoftwareWallet =
      active.catalog.keyDomains.find(item => item.id === scope.keyDomainId)?.source.kind ===
      'software'
    const availableChainAccounts = await atStage('active-wallet', async () =>
      (
        await Promise.all(
          active.availableChainAccounts.map(async item =>
            !isSoftwareWallet ||
            !this.options.isNetworkEnabled ||
            (await this.options.isNetworkEnabled(scope, item.chain.family, item.chain.id))
              ? item
              : null
          )
        )
      ).flatMap(item => (item === null ? [] : [item]))
    )
    const refreshChainIds = chainIds ? new Set(chainIds) : null
    const shouldRefreshChain = (chainId: string) =>
      action === 'refresh' && (refreshChainIds === null || refreshChainIds.has(chainId))
    const local = []
    const remote = []
    for (const item of availableChainAccounts) {
      const { chain } = item
      const reader = this.readers.get(chain.id)
      if (reader === null) {
        throw new Error(`Enabled ${chain.family} Portfolio source is duplicated`)
      }
      if (reader && !reader.refreshActiveSource) local.push(item)
      else remote.push(item)
    }
    const readSource = async ({ chain, chainAccount }: (typeof availableChainAccounts)[number]) => {
      const reader = this.readers.get(chain.id) ?? undefined
      const refresh =
        shouldRefreshChain(chain.id) &&
        (!reader || reader.refreshActiveSource !== undefined) &&
        (options.claimChainRefresh?.(chain.id) ?? true)
      let source
      try {
        if (!reader) throw new Error(`Enabled ${chain.family} Portfolio source is unavailable`)
        source =
          refresh && reader.refreshActiveSource
            ? await reader.refreshActiveSource({
                awaitBitcoin: options.awaitBitcoin,
                requireNewBitcoinScan: options.requireNewBitcoinScan,
                trackBlockHeight: options.trackBlockHeight
              })
            : await reader.readCachedActiveSource({
                generationId: active.generationId,
                chainAccount
              })
      } catch (error) {
        if (refresh) options.onChainRefreshed?.(chain.id)
        return failedSource(chainAccount, error, reader)
      }
      if (!source) {
        return action === 'read'
          ? Object.freeze({
              chainAccount,
              status: 'loading' as const,
              balances: Object.freeze([])
            })
          : null
      }
      if (!sameActiveScope(source, active.generationId, scope.keyDomainId, scope.accountId)) {
        return null
      }
      if (
        source.chainAccount.id !== chainAccount.id ||
        source.chainAccount.scope.chainId !== chain.id ||
        !chainAccountsEqual(source.source.chainAccount, source.chainAccount)
      ) {
        throw new Error(`${chain.family} Portfolio source does not match the active ChainAccount`)
      }
      if (refresh && options.onChainRefreshed) {
        const [result] = buildPortfolioReadModel(
          scope,
          [source.source],
          this.options.chains,
          this.options.assets
        ).chains
        const height = source.blockHeight
        options.onChainRefreshed(chain.id, result, typeof height === 'number' ? height : undefined)
      }
      return source.source
    }
    const sources = [
      ...(await Promise.all(local.map(readSource))),
      ...(await mapWithConcurrency(remote, PORTFOLIO_SOURCE_CONCURRENCY, readSource))
    ]
    if (sources.some(source => source === null)) return null
    return atStage('read-model', () =>
      buildPortfolioReadModel(
        scope,
        sources.filter(source => source !== null),
        this.options.chains,
        this.options.assets
      )
    )
  }
}
