import { bitcoinFeatureRuntimePolicy } from '@/background/bootstrap/feature-flags'
import { backgroundState } from '@/background/bootstrap/runtime-state'
import { backgroundServices } from '@/background/bootstrap/services'
import {
  readTokenDisplayPolicy,
  refreshDetectedEvmAssetsForActiveAccount
} from '@/background/bootstrap/multichain-runtime'
import { credentialSession } from '@/background/wallet/credential-session'
import { refreshConfidentialBalanceSource } from '@/services/confidential/balance-source'
import { BalanceStore } from '@/store/balance/background'
import { BitcoinAddressBalancesCoordinator } from '../chains/bitcoin/bitcoin-address-balances'
import { mapEvmWalletRuntimeError } from '../chains/evm/evm-wallet-runtime-error'
import { runWithSigningHost } from '../hardware/signing-host'

export function createBalanceStore(): BalanceStore {
  return new BalanceStore({
    bitcoin: new BitcoinAddressBalancesCoordinator(),
    runWithSigningHost,
    mapRequestError: mapEvmWalletRuntimeError,
    bitcoinAddressBalancesEnabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
    ready: () => backgroundServices.multichainStartupReady,
    hasUnlockSession: () =>
      backgroundState.networkRestartRequired || backgroundState.walletLockCleanupPending
        ? Promise.resolve(false)
        : credentialSession.hasUnlockSession(),
    readConfidentialSource: () => backgroundState.confidentialFundingCoordinator,
    refreshConfidentialBalance: refreshConfidentialBalanceSource,
    readTokenDisplayPolicy,
    readAssetInventory: model => ({
      userAssets: backgroundState.userEvmAssetRecords,
      detectedAssets: backgroundState.detectedEvmAssetRecords,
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
