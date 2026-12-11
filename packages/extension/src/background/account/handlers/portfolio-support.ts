import type { TokenDisplayPolicy } from '@/core/portfolio'
import type { AssetPriceReadModel } from '@/core/prices/asset-price'
import type { BalanceStore } from '@/store/balance/background'
import type { createBackgroundEvmPortfolioCoordinator } from '@/background/network/evm/evm-balance'
import type { BackgroundMultichainRuntime } from '@/background/network/shared/multichain-runtime'

export interface PortfolioMessageHandlerDeps {
  readonly balanceStore: BalanceStore
  readonly getEvmCoordinator: () => ReturnType<
    typeof createBackgroundEvmPortfolioCoordinator
  > | null
  readonly getIntentsProtocolAssetIds: () => readonly string[]
  readonly multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    | 'userEvmAssetCoordinator'
    | 'detectedEvmAssetCoordinator'
    | 'tokenVisibility'
    | 'userEvmAssetRecords'
    | 'detectedEvmAssetRecords'
  >
  readonly readTokenDisplayPolicy: () => Promise<TokenDisplayPolicy>
  readonly refreshAssetPrices: (assetId?: string) => Promise<AssetPriceReadModel | null>
  readonly refreshMultichainRuntimeForUserAssets: (
    cancelAwaitingApprovals?: boolean,
    chainIds?: readonly string[]
  ) => Promise<void>
}
