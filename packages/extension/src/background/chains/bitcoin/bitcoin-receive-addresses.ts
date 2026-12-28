import type { ChainAccount } from '@/core/accounts/domain'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin'
import type { AccountAddress } from '@/core/chains/contracts/address'
import type { BitcoinAddressDerivationPort } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'

export function bitcoinReceiveAddresses(derivation: BitcoinAddressDerivationPort) {
  return ({ scope }: ChainAccount, accountIndex: number, addresses: readonly AccountAddress[]) =>
    Promise.all(
      BITCOIN_ADDRESS_POLICY.importDiscovery.map(async target => {
        const persisted = addresses.find(address => address.scheme === target.addressScheme)
        if (persisted) {
          return Object.freeze({ ...persisted, preferredForReceive: target.createByDefault })
        }
        const derived = await derivation.deriveAddress(scope.keyDomainId, {
          chainId: scope.chainId,
          addressType: target.addressType,
          accountIndex,
          change: false,
          addressIndex: 0
        })
        return Object.freeze({
          value: derived.address,
          scheme: derived.addressScheme,
          privacy: 'transparent' as const,
          preferredForReceive: target.createByDefault
        })
      })
    )
}
