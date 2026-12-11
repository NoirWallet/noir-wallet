import type { BackgroundMultichainRuntime } from '@/background/network/shared/multichain-runtime'
import type { WalletSessionLifecycle } from '@/background/wallet/session/session-lifecycle'

export interface HardwareProvisioningMessageHandlerDeps {
  readonly walletSessionLifecycle: Pick<WalletSessionLifecycle, 'runTransition'>
}

export interface LedgerSigningMessageHandlerDeps {
  readonly multichainRuntime: Pick<
    BackgroundMultichainRuntime,
    'evmTransferRouter' | 'bitcoinTransferController'
  >
}
