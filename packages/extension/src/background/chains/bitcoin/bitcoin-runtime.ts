import { bitcoinState } from './runtime-state'
import { CHAIN_FAMILY_POLICY } from '@/config/multichain-feature-flags'
import { getBitcoinChainId } from '@/core/chains/registry'
import { formatLogError, logger } from '@/lib/logger'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { ChromeSessionBitcoinPendingTransferStore } from '@/infrastructure/chains/bitcoin'
import { bitcoinAccountHandlers } from '../../messaging/handlers/bitcoin-address-balances'
import { getBitcoinAddressBalancesCoordinator } from './bitcoin-address-balances'
import { getBitcoinAccountPreferences } from './bitcoin-account-preferences'
import { createBitcoinReceiveTargetSelector } from './bitcoin-receive-target'
import { bitcoinFeatureRuntimePolicy } from '../../bootstrap/feature-flags'
import { createBackgroundBitcoinDAppHandler } from '../../dapp/bitcoin/bitcoin-dapp'
import { dispatchDAppChainRequest } from '../../dapp/dapp-network'
import {
  BITCOIN_SESSION_METHODS,
  createDAppSessionScope
} from '../../dapp/dapp-session-capabilities'
import { bitcoinTransferHandlers } from '../../messaging/handlers/transfers/bitcoin'
import { resolveConfiguredBitcoinRpcUrl } from '../../settings/chain-endpoint-settings'
import type { RuntimeBindings } from '../runtime-bindings'
import {
  BackgroundBitcoinTransactionMonitor,
  BITCOIN_TRANSACTION_MONITOR_ALARM
} from './bitcoin-transaction-monitor'
import {
  createBackgroundBitcoinTransferController,
  hasBackgroundBitcoinTransferCapability,
  reloadBackgroundBitcoinRuntime
} from './bitcoin-transfer'

export const bitcoinRuntime = {
  enabled: bitcoinFeatureRuntimePolicy.newOperationsEnabled,
  createReceiveTargetSelector: () =>
    createBitcoinReceiveTargetSelector(DEFAULT_NETWORK, getBitcoinAccountPreferences(), () =>
      getBitcoinAddressBalancesCoordinator().readActive()
    ),
  handlers: bitcoinTransferHandlers,
  accountHandlers: bitcoinAccountHandlers,
  controller: () => bitcoinState.controller,
  invalidationOrder: 3,
  pending: {
    store: new ChromeSessionBitcoinPendingTransferStore(),
    label: CHAIN_FAMILY_POLICY.bitcoin.label
  },
  accountNotifications: {
    chainId: () => getBitcoinChainId(DEFAULT_NETWORK),
    notify: origin => bitcoinState.dapp.notifyAccountsChanged(origin)
  },
  reload: ({ settings }, cancel) =>
    reloadBackgroundBitcoinRuntime(resolveConfiguredBitcoinRpcUrl(settings), cancel),
  monitor: {
    phase: 'reload',
    alarm: BITCOIN_TRANSACTION_MONITOR_ALARM,
    current: () => bitcoinState.monitor,
    onError: error => {
      const { currentWalletId, currentAccountId } = useWalletStore.getState()
      logger.warn(
        `Bitcoin transaction monitor failed: ${formatLogError(error)}`,
        currentWalletId ?? undefined,
        currentAccountId ?? undefined
      )
    },
    configure: ({ settings }) => {
      bitcoinState.monitor = new BackgroundBitcoinTransactionMonitor(
        resolveConfiguredBitcoinRpcUrl(settings)
      )
    }
  },
  mountBefore: 'swap',
  mount: ({ settings }) => {
    const bitcoinRpcUrl = resolveConfiguredBitcoinRpcUrl(settings)
    bitcoinState.controller =
      bitcoinFeatureRuntimePolicy.newOperationsEnabled && hasBackgroundBitcoinTransferCapability()
        ? createBackgroundBitcoinTransferController()
        : null
    return () => {
      bitcoinState.dapp = createBackgroundBitcoinDAppHandler(bitcoinState.controller, bitcoinRpcUrl)
      if (!bitcoinFeatureRuntimePolicy.newOperationsEnabled) return
      return [
        createDAppSessionScope(
          {
            family: 'bitcoin',
            chainId: getBitcoinChainId(DEFAULT_NETWORK),
            chainName: DEFAULT_NETWORK === 'mainnet' ? 'Bitcoin' : 'Bitcoin Testnet',
            iconChain: 'btc',
            methods: BITCOIN_SESSION_METHODS,
            invoke: dispatchDAppChainRequest.bind(null, 'bitcoin')
          },
          bitcoinState.dapp
        )
      ]
    }
  }
} satisfies RuntimeBindings['bitcoin']
