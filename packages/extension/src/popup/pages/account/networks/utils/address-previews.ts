import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import { receivingAddresses } from '@/services/account/account-network-presentation'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'

export function addressPreviewScope(
  currentNetwork: string,
  walletId: string | null,
  accountId: string | null,
  addressRefresh: number
): string {
  return `${currentNetwork}:${walletId}:${accountId}:${addressRefresh}`
}

export function extractAddressPreviews(
  catalog: AccountNetworksCatalogView | null | undefined,
  walletId: string,
  accountId: string,
  bonsai: string | undefined
): Partial<Record<AccountNetworkFamily, string>> {
  const networks = catalog?.accounts.find(
    item => item.walletId === walletId && item.accountId === accountId
  )?.networks
  const zcash = networks?.find(network => network.chain.family === 'zcash')
  const evm = networks?.find(network => network.chain.family === 'evm')
  const near = networks?.find(network => network.chain.family === 'near')
  const zcashAddress = receivingAddresses(zcash, bonsai).addresses[0]?.value
  const evmAddress = evm?.addresses.find(address => address.preferredForReceive)?.value
  const nearAddress = near?.addresses.find(address => address.preferredForReceive)?.value
  return {
    ...(zcashAddress ? { zcash: zcashAddress } : {}),
    ...(evmAddress ? { evm: evmAddress } : {}),
    ...(nearAddress ? { near: nearAddress } : {})
  }
}
