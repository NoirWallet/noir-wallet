import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type { BitcoinSupportedAddressType } from '../bitcoin'
import type { ChainDefinition } from '../registry'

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

export interface AccountAddresses {
  readonly addresses: readonly AccountAddress[]
  readonly privateExecutionAddress?: string
}

export type AddressMode = 'public' | 'private'
export type ValidationScope = Pick<ChainDefinition, 'id' | 'network'>

export interface AddressAdapter {
  readonly getAddress: (account: AccountAddresses, mode?: AddressMode) => AccountAddress | undefined
  readonly validateAddress: (value: string, chain: ValidationScope, scheme?: string) => string
}
