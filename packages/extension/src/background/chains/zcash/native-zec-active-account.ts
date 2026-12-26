import { getZcashChainId } from '@/core/chains/registry'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { mergeShieldedReceiveAddressHistory } from '@/core/wallet/shielded-address-history'
import { getBonsaiReceiveAddress, type ZcashReceiverLookup } from '@/core/zcash/account-addresses'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import type { AccountData, Network, WalletItem } from '@/types'
import type { AccountNetworksCatalog } from '../../account/account-networks'
import type { NativeZecActiveAccountSnapshot } from '../../swap/native-zec-intents-swap'
import type { WalletDAppActiveAccount } from '../../dapp/wallet-dapp-connection'

export interface NativeZecWalletStoreView {
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
  readonly currentNetwork: Network
  getAccount(walletId: string, accountId: string): AccountData | undefined
  getWallet(walletId: string): WalletItem | undefined
}

function catalogZcashRefundAddresses(
  catalog: AccountNetworksCatalog | null,
  walletId: string,
  accountId: string,
  network: Network
): readonly string[] {
  const zcash = catalog?.accounts
    .find(account => account.walletId === walletId && account.accountId === accountId)
    ?.networks.find(entry => entry.chainId === getZcashChainId(network))
  if (!zcash) return []
  const addressFor = (scheme: string) =>
    zcash.addresses.find(address => address.scheme === scheme)?.value
  return [
    addressFor('zcash-transparent-p2pkh'),
    addressFor('zcash-shielded-unified'),
    addressFor('zcash-full-unified')
  ].filter((address): address is string => Boolean(address))
}

export async function readNativeZecActiveAccountSnapshot(deps: {
  readonly rehydrate: () => Promise<void>
  readonly readWallet: () => NativeZecWalletStoreView
  readonly readActiveAccount: () => Promise<WalletDAppActiveAccount | null>
  readonly readCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly zcashReceivers: ZcashReceiverLookup
}): Promise<NativeZecActiveAccountSnapshot> {
  await deps.rehydrate()
  const state = deps.readWallet()
  const network = state.currentNetwork
  const pointersSet = Boolean(state.currentWalletId && state.currentAccountId)
  let walletId = state.currentWalletId
  let accountId = state.currentAccountId
  if (!pointersSet) {
    const active = await deps.readActiveAccount()
    walletId = active?.reference.walletId ?? null
    accountId = active?.reference.accountId ?? null
  }
  const account = walletId && accountId ? state.getAccount(walletId, accountId) : undefined
  const zcashAccount =
    account && isAccountNetworkEnabled(account, network, 'zcash') ? account : undefined
  const addresses = zcashAccount?.addresses
  const storeRefundAddresses = [
    addresses?.transparent,
    addresses?.shielded,
    addresses?.fullUnified
  ].filter((address): address is string => Boolean(address))
  const refundAddresses =
    pointersSet || account || !walletId || !accountId
      ? storeRefundAddresses
      : catalogZcashRefundAddresses(await deps.readCatalog(), walletId, accountId, network)
  const bonsaiReceiveAddress =
    walletId && zcashAccount && isBonsaiEnabled(network)
      ? getBonsaiReceiveAddress(state.getWallet(walletId), accountId, network)
      : undefined
  const history = mergeShieldedReceiveAddressHistory(
    zcashAccount?.networkShieldedReceiveAddressHistory?.[network]
  )
  return {
    network,
    walletId,
    accountId,
    refundAddresses,
    bonsaiReceiveAddress,
    ownsBonsaiReceiver: (address: string) =>
      Boolean(bonsaiReceiveAddress) &&
      !!walletId &&
      !!accountId &&
      deps.zcashReceivers.ownsBonsaiReceiver({ walletId, accountId, address }),
    shieldedRefundAddressHistory: history.flatMap(({ shielded, fullUnified }) => [
      shielded,
      fullUnified
    ])
  }
}
