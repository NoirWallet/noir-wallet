import { backgroundState } from '@/background/bootstrap/runtime-state'
import { evmState } from '../chains/evm/runtime-state'
import { backgroundServices } from '@/background/bootstrap/services'
import {
  readTokenDisplayPolicy,
  refreshDetectedEvmAssetsForActiveAccount
} from '@/background/bootstrap/multichain-runtime'
import { credentialSession } from '@/background/wallet/credential-session'
import { refreshConfidentialBalanceSource } from '@/services/shield/balance-source'
import { BalanceStore } from './balance-runtime'
import { mapEvmWalletRuntimeError } from '../chains/evm/evm-wallet-runtime-error'
import { runWithSigningHost } from '../hardware/signing-host'

export function createBalanceStore(): BalanceStore {
  return new BalanceStore({
    runWithSigningHost,
    mapRequestError: mapEvmWalletRuntimeError,
    ready: () => backgroundServices.multichainStartupReady,
    hasUnlockSession: () =>
      backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
        ? Promise.resolve(false)
        : credentialSession.hasUnlockSession(),
    readConfidentialSource: () => backgroundState.confidentialFundingCoordinator,
    refreshConfidentialBalance: refreshConfidentialBalanceSource,
    readTokenDisplayPolicy,
    readAssetInventory: model => ({
      userAssets: evmState.userAssetRecords,
      detectedAssets: evmState.detectedAssetRecords,
      protocolAssets: Object.freeze([
        ...backgroundState.intentsProtocolAssets,
        ...(backgroundState.confidentialFundingCoordinator?.getPortfolioAssetDefinitions(model) ??
          [])
      ])
    }),
    discoverTokens: refreshDetectedEvmAssetsForActiveAccount,
    observe: () => {
      void backgroundServices.assetPriceStore
        .then(store => store.onPortfolioChanged())
        .catch(() => {})
    }
  })
}
