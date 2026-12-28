import type { ChainAccount, ChainAccountScope } from '@/core/accounts/domain'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import type { AccountAddress } from '@/core/chains/contracts/address'
import type { ChainFamily } from '@/core/chains/registry'
import type { KeyDomainId, KeyDomainSource } from '@/core/keyring/domain'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import {
  createEvmPrivateAddressReader,
  globalPeaReader,
  type GlobalPeaDerivation
} from '@/infrastructure/chains/evm/evm-account-identity'
import {
  BitcoinMultichainDerivationClient,
  type BitcoinAddressDerivationPort
} from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { readHardwarePrivateAddress } from '../hardware/private-account'
import { credentialSession } from '../wallet/credential-session'
import { bitcoinReceiveAddresses } from './bitcoin/bitcoin-receive-addresses'

export interface AccountAddressSources {
  readonly getZcashShieldedReceiveAddress?: (scope: ChainAccountScope) => string | null
  readonly bitcoinDerivation?: BitcoinAddressDerivationPort
  readonly readHardwarePrivateAddress?: typeof readHardwarePrivateAddress
  readonly evmPeaDerivation?: GlobalPeaDerivation
  readonly nearPeaDerivation?: {
    deriveNearPea(
      keyDomainId: KeyDomainId,
      accountIndex: number
    ): Promise<{ readonly address: string }>
  }
}

export function createAccountAddressSources(
  getZcashShieldedReceiveAddress: AccountAddressSources['getZcashShieldedReceiveAddress']
): AccountAddressSources {
  return {
    bitcoinDerivation: new BitcoinMultichainDerivationClient({ credentials: credentialSession }),
    evmPeaDerivation: new EvmMultichainSigningClient({ credentials: credentialSession }),
    nearPeaDerivation: new NearMultichainSigningClient({ credentials: credentialSession }),
    readHardwarePrivateAddress,
    getZcashShieldedReceiveAddress
  }
}

export const accountIdentityReaders = Object.freeze({
  readHardwarePrivateAddress,
  resolvePrivateExecutionAddress: globalPeaReader(
    new EvmMultichainSigningClient({ credentials: credentialSession }),
    () => credentialSession.hasUnlockSession()
  )
})

export function privateAddressReaders(
  options: AccountAddressSources,
  keyDomainId: KeyDomainId
): Partial<
  Record<ChainFamily, (index: number, entry?: ChainAccount) => Promise<string> | undefined>
> {
  return {
    evm: (index, entry) =>
      options.evmPeaDerivation
        ?.deriveGlobalPea(
          keyDomainId,
          entry ? parseEvmAccountBinding(entry, entry.scope.chainId).addressIndex : index
        )
        .then(result => result.address),
    near: index =>
      options.nearPeaDerivation?.deriveNearPea(keyDomainId, index).then(result => result.address)
  }
}

interface AccountAddressAdapter {
  readonly project?: (
    entry: ChainAccount,
    addresses: readonly AccountAddress[]
  ) => {
    readonly addresses: readonly AccountAddress[]
    readonly accountDerivationPath?: string
  }
  readonly deriveSoftware?: (
    entry: ChainAccount,
    index: number,
    addresses: readonly AccountAddress[]
  ) => Promise<readonly AccountAddress[]>
  readonly readBound?: (context: {
    readonly chainAccount: ChainAccount
    readonly keyDomainSource: KeyDomainSource
    readonly generationId: StorageV2GenerationId
  }) => Promise<string | undefined> | undefined
}

export function accountAddressAdapters(
  options: AccountAddressSources
): Partial<Record<ChainFamily, AccountAddressAdapter>> {
  const bitcoin = options.bitcoinDerivation
  return {
    zcash: {
      project(entry, addresses) {
        const selected = options.getZcashShieldedReceiveAddress?.(entry.scope)
        return {
          accountDerivationPath: entry.derivation.path,
          addresses: selected
            ? addresses.map(address =>
                address.scheme === 'zcash-shielded-unified' && address.preferredForReceive
                  ? Object.freeze({ ...address, value: selected })
                  : address
              )
            : addresses
        }
      }
    },
    bitcoin: bitcoin && { deriveSoftware: bitcoinReceiveAddresses(bitcoin) },
    evm: {
      readBound: createEvmPrivateAddressReader({
        readHardwarePrivateAddress: options.readHardwarePrivateAddress
      })
    },
    near: { readBound: ({ chainAccount }) => options.readHardwarePrivateAddress?.(chainAccount) }
  }
}
