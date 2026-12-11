import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { AccountNetworksCatalog } from '@/ports/runtime/account-context'
import type { WalletRuntimePorts } from '@/ports/runtime/wallet-runtime'
import { useWalletStore } from '@/store/wallet-store'
import type { ConfidentialFundingCoordinator } from './providers/near-confidential/coordinator'
import {
  createNearConfidentialShieldAdapter,
  type NearConfidentialShieldAdapter
} from './providers/near-confidential/adapter'
import { createZcashShieldAdapter } from './providers/zcash-shield/adapter'
import type { ShieldProviderAdapter } from './definition'
import type { ShieldContext, ShieldScope } from './types'

export interface ShieldRuntimeAdapters {
  readonly 'near-confidential': NearConfidentialShieldAdapter | null
  readonly 'zcash-shield': ShieldProviderAdapter
}

export interface ShieldRuntime {
  readonly adapters: ShieldRuntimeAdapters
  readonly readContext: () => Promise<ShieldContext>
  readonly assertScope: (scope: ShieldScope) => Promise<void>
}

export interface BackgroundShieldRuntimeDeps {
  readonly confidentialFundingCoordinator: ConfidentialFundingCoordinator | null
  readonly readAccountCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly assertActiveAccountScope: (walletId: string, accountId: string) => Promise<void>
  readonly prepareWalletCore: (walletId: string, accountId: string) => Promise<void>
  readonly executeZcashTransaction: (params: Readonly<Record<string, unknown>>) => Promise<unknown>
  readonly wallet: Pick<
    WalletRuntimePorts,
    'credentials' | 'zcash' | 'transactions' | 'addressesChanged'
  >
}

export function createBackgroundShieldRuntime(deps: BackgroundShieldRuntimeDeps): ShieldRuntime {
  return {
    adapters: {
      'near-confidential': deps.confidentialFundingCoordinator
        ? createNearConfidentialShieldAdapter(deps.confidentialFundingCoordinator)
        : null,
      'zcash-shield': createZcashShieldAdapter({
        recordPending: (accountKey, transaction) =>
          deps.wallet.transactions.addTransaction({
            accountKey,
            transaction: transaction as never
          }),
        startExecution: params => {
          void deps.executeZcashTransaction(params).catch(console.warn)
        },
        rotateReceiveAddress: async scope => {
          await deps.assertActiveAccountScope(scope.walletId, scope.accountId)
          await deps.prepareWalletCore(scope.walletId, scope.accountId)
          const addresses = await deps.wallet.zcash.rotateShieldedReceiveAddress(
            scope.walletId,
            scope.accountId
          )
          await deps.wallet.addressesChanged({
            walletId: scope.walletId,
            accountId: scope.accountId,
            accounts: { transparent: addresses.transparent, shielded: addresses.shielded }
          })
          return addresses
        },
        selectReceiveAddress: async (scope, shielded) => {
          await deps.assertActiveAccountScope(scope.walletId, scope.accountId)
          if (!(await deps.wallet.credentials.hasUnlockSession())) {
            throw new Error('Wallet is locked. Please unlock and try again.')
          }
          const addresses = await deps.wallet.zcash.setShieldedReceiveAddress(
            scope.walletId,
            scope.accountId,
            shielded
          )
          await deps.wallet.addressesChanged({
            walletId: scope.walletId,
            accountId: scope.accountId,
            accounts: { transparent: addresses.transparent, shielded: addresses.shielded }
          })
          return addresses
        },
        estimateShieldFee: (marginalFeeZats, feeQuoteId) =>
          deps.wallet.zcash.estimateShieldFee(marginalFeeZats, feeQuoteId),
        hardwareSigner: async scope => {
          const wallet = useWalletStore.getState().getWallet(scope.walletId)
          return isZcashHardwareKeySource(wallet?.keySource)
        }
      })
    },
    readContext: async () => {
      const state = useWalletStore.getState()
      const catalog = await deps.readAccountCatalog()
      const chains = new Map(
        createBuildAddressGatedChainRegistry(
          createInitialProductChainRegistry(state.currentNetwork)
        )
          .list()
          .map(chain => [String(chain.id), chain] as const)
      )
      const summary =
        catalog?.accounts.find(
          item =>
            item.walletId === state.currentWalletId && item.accountId === state.currentAccountId
        ) ?? null
      return {
        network: state.currentNetwork,
        account: summary
          ? {
              ...summary,
              networks: summary.networks.flatMap(network => {
                const chain = chains.get(network.chainId)
                return chain
                  ? [
                      {
                        chain,
                        addresses: network.addresses,
                        accountDerivationPath: network.accountDerivationPath,
                        privateExecutionAddress: network.privateExecutionAddress
                      }
                    ]
                  : []
              })
            }
          : null,
        keySource: state.currentWalletId
          ? state.getWallet(state.currentWalletId)?.keySource
          : undefined,
        enabledFlags: readEnabledChainFeatureFlags()
      }
    },
    assertScope: async scope => {
      if (useWalletStore.getState().currentNetwork !== scope.network) {
        throw new Error('Shield account scope is invalid')
      }
      await deps.assertActiveAccountScope(scope.walletId, scope.accountId)
    }
  }
}
