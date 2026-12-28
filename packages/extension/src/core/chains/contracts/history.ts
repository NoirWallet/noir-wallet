import type { ActivityItem, ActivityScope } from '@/core/activity'
import type { ChainDefinition } from '@/core/chains/registry'

export interface ActivityReadOptions {
  readonly forDisplay?: boolean
  readonly includeSupplemental?: boolean
  readonly accountMode?: 'main' | 'private' | 'all'
  readonly chainIds?: readonly string[]
  readonly historyPageCount?: number
  readonly protocolProvider?: 'Confidential Intents'
}

export type HistoryMode = NonNullable<ActivityReadOptions['accountMode']>

export interface HistorySnapshot {
  readonly items: readonly ActivityItem[]
  readonly retryAfterByChainId: Readonly<Record<string, number>>
  readonly hasMoreByChainId: ReadonlySet<string>
  readonly hasMoreKeys: ReadonlySet<string>
}

export interface HistoryReader {
  readonly readCache?: (
    scope: ActivityScope,
    mode: HistoryMode,
    chainIds: ReadonlySet<string>
  ) => Promise<HistorySnapshot>
  readonly refresh: (input: {
    readonly scope: ActivityScope
    readonly mode: HistoryMode
    readonly chainIds: ReadonlySet<string>
    readonly fallback: readonly ActivityItem[]
    readonly pageCount: number
    readonly hasMoreKeys: ReadonlySet<string>
    readonly partition: string
  }) => Promise<readonly ActivityItem[]>
}

export type HistoryFactories = Partial<
  Record<ChainDefinition['family'], (chain: ChainDefinition) => HistoryReader | undefined>
>

export interface HistoryRegistration {
  readonly chain: ChainDefinition
  readonly reader: HistoryReader
}
