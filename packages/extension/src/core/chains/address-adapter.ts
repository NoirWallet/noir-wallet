import { parseEvmAddress } from '@/core/dapp/eip1193'
import { parseZcashAddress } from '@/core/zcash/address'
import {
  BITCOIN_ADDRESS_POLICY,
  parseSupportedBitcoinAddress,
  type BitcoinSupportedAddressType
} from './bitcoin'
import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import { parseNearAccountId } from './near/identifiers'
import { parseSolanaPublicKey } from './solana/identifiers'
import type { ChainDefinition } from './registry'

export type AdditionalReceiveTarget<Scope> = Readonly<
  Scope & { address: string } & (
      | { kind: 'bitcoin'; addressType: BitcoinSupportedAddressType }
      | { kind: Exclude<AdapterFamily, 'bitcoin' | 'zcash'> }
    )
>

export interface AccountAddress {
  readonly value: string
  readonly scheme: string
  readonly privacy: 'transparent' | 'shielded' | 'mixed'
  readonly preferredForReceive: boolean
}

interface AccountAddresses {
  readonly addresses: readonly AccountAddress[]
  readonly privateExecutionAddress?: string
}

type AddressMode = 'public' | 'private'
type ValidationScope = Pick<ChainDefinition, 'id' | 'network'>

export interface AddressAdapter {
  readonly getAddress: (account: AccountAddresses, mode?: AddressMode) => AccountAddress | undefined
  readonly validateAddress: (value: string, chain: ValidationScope, scheme?: string) => string
}

function publicAddress(account: AccountAddresses, mode: AddressMode = 'public') {
  if (mode !== 'public') return undefined
  return account.addresses.find(address => address.preferredForReceive) ?? account.addresses[0]
}

function executionAddress(scheme: 'evm' | 'near'): AddressAdapter['getAddress'] {
  return (account, mode) => {
    if (mode !== 'private') return publicAddress(account)
    const value = account.privateExecutionAddress
    return value ? { value, scheme, privacy: 'transparent', preferredForReceive: false } : undefined
  }
}

function validateZcashAddress(value: string, chain: ValidationScope, scheme?: string) {
  const network = chain.network.kind
  if (network !== 'mainnet' && network !== 'testnet') throw new Error('Invalid Zcash network')
  if (scheme === undefined) return parseZcashAddress(value, network).address
  const shielded =
    scheme === 'zcash-shielded-unified' && value.startsWith(network === 'mainnet' ? 'u1' : 'utest1')
  const transparent =
    scheme === 'zcash-transparent-p2pkh' && value.startsWith(network === 'mainnet' ? 't1' : 'tm')
  if (!shielded && !transparent) throw new Error('Invalid Zcash Account network Address')
  return value
}

export const addressAdapters = Object.freeze({
  evm: {
    getAddress: executionAddress('evm'),
    validateAddress(value: string, _chain?: ValidationScope, scheme?: string) {
      if (scheme !== undefined && scheme !== 'evm') throw new Error('Invalid EVM address scheme')
      parseEvmAddress(value)
      return value
    }
  },
  solana: {
    getAddress: publicAddress,
    validateAddress(value: string, _chain?: ValidationScope, scheme?: string) {
      if (scheme !== undefined && scheme !== 'solana')
        throw new Error('Invalid Solana address scheme')
      return parseSolanaPublicKey(value)
    }
  },
  bitcoin: {
    getAddress: publicAddress,
    validateAddress(value: string, chain: ValidationScope, scheme?: string) {
      const target = BITCOIN_ADDRESS_POLICY.importDiscovery.find(
        item => item.addressScheme === scheme
      )
      if (scheme !== undefined && !target) throw new Error('Invalid Bitcoin address scheme')
      return parseSupportedBitcoinAddress(value, chain.id, target?.addressType)
    }
  },
  near: {
    getAddress: executionAddress('near'),
    validateAddress(value: string, _chain?: ValidationScope, scheme?: string) {
      if (scheme !== undefined && scheme !== 'near') throw new Error('Invalid NEAR address scheme')
      return parseNearAccountId(value)
    }
  },
  zcash: { getAddress: publicAddress, validateAddress: validateZcashAddress }
} satisfies Record<AdapterFamily, AddressAdapter>)

export function getAccountAddress(
  account: (AccountAddresses & { readonly chain: Pick<ChainDefinition, 'family'> }) | undefined,
  mode: AddressMode = 'public'
) {
  const family = account?.chain.family
  if (!account || !isAdapterFamily(family)) return undefined
  return addressAdapters[family].getAddress(account, mode)
}
