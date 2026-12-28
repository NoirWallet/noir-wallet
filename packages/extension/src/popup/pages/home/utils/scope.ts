import { resolveEffectiveAccountNetworks } from '@/services/account/account-networks-client'
import { getAccountDisplayName } from '@/lib/format'
import type { AccountData, Network, WalletItem } from '@/types'
import {
  resolveEffectiveActiveAccountIdentity,
  type ActiveAccountIdentity
} from '../../../lib/effective-active-account'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import {
  isAccountNetworkEnabled,
  isRetainedV1ZcashOnlyAccount
} from '@/core/wallet/account-network-selection'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'

export function resolveHomeEffectiveAccount(
  switchingTo: ActiveAccountIdentity | null | undefined,
  currentWalletId: string | null,
  currentAccountId: string | null,
  nativeAccount: ActiveAccountIdentity | null
): ActiveAccountIdentity | null {
  return (
    switchingTo ??
    resolveEffectiveActiveAccountIdentity({
      currentWalletId,
      currentAccountId,
      nativeAccount
    })
  )
}

export function resolveHomeStorageV2Account(
  switchingTo: {
    readonly catalog?: { readonly accounts: readonly AccountNetworksView[] } | null
    readonly walletId: string
    readonly accountId: string
  } | null,
  activeAccount: AccountNetworksView | null
): AccountNetworksView | null {
  return switchingTo
    ? resolveEffectiveAccountNetworks(
        switchingTo.catalog?.accounts ?? [],
        switchingTo.walletId,
        switchingTo.accountId
      )
    : activeAccount
}

export function resolveHomeAccountDisplayName(input: {
  readonly switchingToName: string | undefined
  readonly storageDisplayName: string | undefined
  readonly currentAccount: AccountData | null
  readonly currentWalletId: string | null
  readonly accountDisplayNames: Record<string, string>
}): string {
  return (
    input.switchingToName ??
    input.storageDisplayName ??
    (input.currentAccount && input.currentWalletId
      ? getAccountDisplayName(
          input.currentWalletId,
          input.currentAccount.id,
          input.currentAccount.name,
          input.accountDisplayNames
        )
      : 'Account 1')
  )
}

export function resolveHomeSupportsZcash(
  storageV2Account: AccountNetworksView | null,
  currentAccount: AccountData | null,
  currentNetwork: Network
): boolean {
  return (
    storageV2Account?.networks.some(network => network.chain.family === 'zcash') ??
    (currentAccount ? isAccountNetworkEnabled(currentAccount, currentNetwork, 'zcash') : false)
  )
}

export function resolveShowGasStationEntry(input: {
  readonly accountCatalog: { readonly accounts: readonly AccountNetworksView[] } | null
  readonly storageV2Account: AccountNetworksView | null
  readonly currentWallet: WalletItem | null
  readonly currentAccount: AccountData | null
  readonly currentNetwork: Network
  readonly accountNetworksLoading: boolean
  readonly accountContextChanging: boolean
}): boolean {
  const { interactionRequired } = getAccountExecutionCapabilities(
    input.storageV2Account?.walletSource,
    input.currentWallet?.keySource
  )
  const selectedNetworkFamilies = input.currentAccount?.networkSelections?.[input.currentNetwork]
  const localZcashOnlyAccount = Boolean(
    selectedNetworkFamilies?.length && selectedNetworkFamilies.every(family => family === 'zcash')
  )
  const catalogZcashOnlyAccount = Boolean(
    input.storageV2Account &&
    input.storageV2Account.networks.length > 0 &&
    input.storageV2Account.networks.every(network => network.chain.family === 'zcash')
  )
  const hardwareNetworksPending =
    !input.storageV2Account &&
    interactionRequired &&
    (input.accountNetworksLoading || input.accountContextChanging)
  const currentAccountShowsGasStation = input.storageV2Account
    ? !catalogZcashOnlyAccount
    : !localZcashOnlyAccount && !hardwareNetworksPending
  return input.accountCatalog
    ? Boolean(resolveGasStationPrimaryAccountFromCatalog(input.accountCatalog)) &&
        currentAccountShowsGasStation
    : !usesWalletSigning(input.storageV2Account?.walletSource ?? input.currentWallet?.keySource) &&
        currentAccountShowsGasStation
}

export function resolveShowV1NetworkGuide(
  currentWallet: WalletItem | null,
  currentAccount: AccountData | null,
  currentNetwork: Network
): boolean {
  return isRetainedV1ZcashOnlyAccount(currentWallet, currentAccount, currentNetwork)
}

export function resolveHomeSupportsSwap(
  storageV2Account: AccountNetworksView | null,
  currentAccount: AccountData | null,
  accountNetworksLoading: boolean
): boolean {
  return (
    storageV2Account?.networks.some(network =>
      ['zcash', 'evm', 'bitcoin', 'near'].includes(network.chain.family)
    ) ??
    (Boolean(currentAccount) || accountNetworksLoading)
  )
}
