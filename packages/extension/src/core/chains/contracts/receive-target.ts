import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type { BitcoinAddressType } from '../bitcoin/address-policy'
import type { ChainDefinition } from '../registry'

type ReceiveTargetMetadata = {
  [Family in Exclude<AdapterFamily, 'bitcoin' | 'zcash'>]: object
} & { bitcoin: { readonly addressType: BitcoinAddressType } }

export type ReceiveTargetFamily = keyof ReceiveTargetMetadata

export type ReceiveTargetSelection<Family extends ReceiveTargetFamily> = Readonly<
  { address: string } & ReceiveTargetMetadata[Family]
>

export type AdditionalReceiveTarget<
  Scope,
  Family extends ReceiveTargetFamily = ReceiveTargetFamily
> = {
  [Kind in Family]: Readonly<Scope & { kind: Kind } & ReceiveTargetSelection<Kind>>
}[Family]

export interface ReceiveTargetDecoder<Family extends ReceiveTargetFamily> {
  readonly metadataKeys: readonly (keyof ReceiveTargetMetadata[Family] & string)[]
  readonly decode: (
    chain: ChainDefinition,
    address: string,
    target: Readonly<Record<string, unknown>>
  ) => AdditionalReceiveTarget<object, Family>
}
