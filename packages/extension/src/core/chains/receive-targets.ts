import { hasExactKeys } from '@/lib/record'
import {
  CHAIN_FAMILY_POLICY,
  isAdapterFamily,
  type AdapterFamily
} from '@/config/multichain-feature-flags'
import { bitcoinReceiveTargetDecoder } from './bitcoin/receive-target'
import type {
  AdditionalReceiveTarget,
  ReceiveTargetDecoder,
  ReceiveTargetFamily
} from './contracts/receive-target'
import type { ChainDefinition } from './registry'
import { addressAdapters } from './registry/addresses'

const receiveTargetOverrides = {
  bitcoin: bitcoinReceiveTargetDecoder,
  zcash: false
} as const satisfies {
  readonly [Family in ReceiveTargetFamily]?: ReceiveTargetDecoder<Family>
} & Readonly<Record<Exclude<AdapterFamily, ReceiveTargetFamily>, false>>

function hasReceiveTargetOverride(
  family: AdapterFamily
): family is keyof typeof receiveTargetOverrides {
  return Object.prototype.hasOwnProperty.call(receiveTargetOverrides, family)
}

export function supportsAdditionalReceiveTargets(
  chain: ChainDefinition
): chain is ChainDefinition & { readonly family: ReceiveTargetFamily } {
  const { family, capabilities } = chain
  if (
    !isAdapterFamily(family) ||
    !Object.prototype.hasOwnProperty.call(addressAdapters, family) ||
    capabilities.address.status !== 'available'
  ) {
    return false
  }
  return hasReceiveTargetOverride(family)
    ? Boolean(receiveTargetOverrides[family])
    : capabilities.address.addressSchemes.length === 1
}

function readReceiveAddress(
  target: Readonly<Record<string, unknown>>,
  metadataKeys: readonly string[] = []
): string {
  if (
    typeof target.address !== 'string' ||
    !hasExactKeys(target, ['chainId', 'kind', 'address', ...metadataKeys])
  ) {
    throw new Error('Receive target has invalid fields')
  }
  return target.address
}

export function decodeReceiveTarget(
  chain: ChainDefinition,
  target: Readonly<Record<string, unknown>>
): AdditionalReceiveTarget<object> {
  if (target.chainId !== chain.id || target.kind !== chain.family) {
    throw new Error('Invalid receive target chain')
  }
  if (!supportsAdditionalReceiveTargets(chain)) {
    throw new Error('Unsupported receive target kind')
  }
  const { family } = chain
  if (hasReceiveTargetOverride(family)) {
    const decoder = receiveTargetOverrides[family]
    return decoder.decode(chain, readReceiveAddress(target, decoder.metadataKeys), target)
  }

  const address = readReceiveAddress(target)
  const [scheme] = chain.capabilities.address.addressSchemes
  try {
    return {
      kind: family,
      address: addressAdapters[family].validateAddress(address, chain, scheme)
    }
  } catch (cause) {
    throw new Error(`Active ${CHAIN_FAMILY_POLICY[family].label} receive Address is invalid`, {
      cause
    })
  }
}
