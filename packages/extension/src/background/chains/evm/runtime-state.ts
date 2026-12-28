import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { UserEvmAssetCoordinator } from '@/infrastructure/chains/evm'
import type { ChromeTokenVisibilityRepository } from '@/infrastructure/portfolio/chrome-token-visibility'
import type { DetectedEvmAssetCoordinator } from '@/services/tokens/detected-evm-asset-coordinator'
import type { createBackgroundEvmDAppHandler } from '../../dapp/evm/evm-dapp'
import type { EvmDAppOriginRuntime } from '../../dapp/evm/evm-dapp-origin-runtime'
import type { BackgroundEvmTransactionMonitor } from './evm-transaction-monitor'
import type { BackgroundEvmTransferRouter } from './evm-transfer'
import type { createBackgroundEvmPortfolioCoordinator } from '../../portfolio/evm-portfolio'

export const evmState = {
  monitor: null as BackgroundEvmTransactionMonitor | null,
  router: null as BackgroundEvmTransferRouter | null,
  dapp: undefined as unknown as ReturnType<typeof createBackgroundEvmDAppHandler>,
  origins: undefined as unknown as EvmDAppOriginRuntime,
  generation: crypto.randomUUID(),
  portfolioConformanceCoordinator: null as ReturnType<
    typeof createBackgroundEvmPortfolioCoordinator
  > | null,
  userAssetCoordinator: null as UserEvmAssetCoordinator | null,
  detectedAssetCoordinator: null as DetectedEvmAssetCoordinator | null,
  tokenVisibility: null as ChromeTokenVisibilityRepository | null,
  userAssetRecords: Object.freeze([]) as readonly UserEvmAssetRecord[],
  detectedAssetRecords: Object.freeze([]) as readonly DetectedEvmAssetRecord[]
}
