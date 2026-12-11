import type { BitcoinFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import type { BalanceStore } from '@/store/balance/background'
import type { ChainEndpointSettingsCoordinator } from '@/background/network/shared/chain-endpoint-settings'
import type { BackgroundMultichainRuntime } from '@/background/network/shared/multichain-runtime'
import type { createZcashAccountOperations } from '@/background/network/zcash/zcash-account-operations'
import type { createBackgroundWalletRuntime } from '@/background/wallet/background-wallet-runtime'
import type { WalletCleanupCoordinator } from '@/background/wallet/wallet-cleanup'
import type { createAccountSwitchHandlers } from '@/background/account/account-switch'

export interface AccountMessageHandlerDeps
  extends
    Pick<
      ReturnType<typeof createBackgroundWalletRuntime>,
      'handleAccountSwitched' | 'handleWalletCreated'
    >,
    Pick<
      ReturnType<typeof createAccountSwitchHandlers>,
      'handleAccountSwitchedMessage' | 'handleSwitchWalletAccount'
    >,
    Pick<
      ReturnType<typeof createZcashAccountOperations>,
      'handleAddWalletAccount' | 'handleInspectNextZcashAccountHistory'
    > {
  readonly balanceStore: Pick<BalanceStore, 'setBitcoinAddressType' | 'refreshActive'>
  readonly bitcoinFeatureRuntimePolicy: BitcoinFeatureRuntimePolicy
  readonly chainEndpointSettingsCoordinator: Pick<ChainEndpointSettingsCoordinator, 'read'>
  readonly multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    | 'bitcoinDAppHandler'
    | 'additionalReceiveTargetsCoordinator'
    | 'accountNetworksCoordinator'
    | 'multichainSessionDAppHandler'
    | 'scheduleReload'
  >
  readonly walletCleanupCoordinator: WalletCleanupCoordinator
}
