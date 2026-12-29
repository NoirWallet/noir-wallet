import type { ChainAccount } from '@/core/accounts/domain'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin'
import { getBitcoinChainId, parseChainId } from '@/core/chains/registry'
import type { KeyDomainId } from '@/core/keyring/domain'
import type { Network } from '@/types'
import type { AccountAddress } from '@/core/chains/contracts/address'
import {
  BitcoinMultichainDerivationClient,
  type BitcoinAddressDerivationPort
} from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { credentialSession } from '../../wallet/credential-session'

export const bitcoinDerivation = new BitcoinMultichainDerivationClient({
  credentials: credentialSession
})

export function deriveBitcoinNetworkAddress(
  keyDomainId: KeyDomainId,
  network: Network,
  accountIndex: number
) {
  return bitcoinDerivation.deriveAddress(keyDomainId, {
    chainId: parseChainId(getBitcoinChainId(network)).id,
    addressType: BITCOIN_ADDRESS_POLICY.defaultCreate.addressType,
    accountIndex,
    change: false,
    addressIndex: 0
  })
}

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
