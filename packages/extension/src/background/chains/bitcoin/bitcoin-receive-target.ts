import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin/address-policy'
import type { BitcoinAddressBalanceCatalog } from '@/core/chains/bitcoin/address-balances'
import type { Network } from '@/types'
import type { ReceiveTargetSelector } from '../../account/receive-target-selection'
import {
  DEFAULT_BITCOIN_ADDRESS_TYPE,
  type BitcoinAccountPreferencesRepository
} from './bitcoin-account-preferences'

export function createBitcoinReceiveTargetSelector(
  network: Network,
  preferences: Pick<BitcoinAccountPreferencesRepository, 'get'>,
  readAddressBalances: () => Promise<BitcoinAddressBalanceCatalog | null>
): ReceiveTargetSelector<'bitcoin'> {
  return async ({ chain, addresses }, scope) => {
    const addressType = await preferences.get({ ...scope, network })
    if (addressType === DEFAULT_BITCOIN_ADDRESS_TYPE) {
      const preferred = addresses.find(
        candidate =>
          candidate.scheme === BITCOIN_ADDRESS_POLICY.defaultCreate.addressScheme &&
          candidate.preferredForReceive
      )
      if (preferred?.value) return { addressType, address: preferred.value }
    }

    const catalog = await readAddressBalances()
    if (
      !catalog ||
      catalog.walletId !== scope.keyDomainId ||
      catalog.accountId !== scope.accountId ||
      catalog.chainId !== chain.id
    ) {
      throw new Error('Active Bitcoin receive Address is unavailable')
    }
    const address = catalog.addresses.find(
      candidate =>
        candidate.addressType === addressType && !candidate.change && candidate.addressIndex === 0
    )
    if (!address) throw new Error('Active Bitcoin receive Address is unavailable')
    return { addressType, address: address.value }
  }
}
