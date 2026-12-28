import { hasExactKeys } from '@/lib/record'
import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { bitcoinReceiveTargetDecoder } from './bitcoin/receive-target'
import type {
  AdditionalReceiveTarget,
  ReceiveTargetDecoder,
  ReceiveTargetFamily
} from './contracts/receive-target'
import type { ChainDefinition } from './registry'
import { addressAdapters } from './registry/addresses'

function singleSchemeReceiveTarget<Family extends AdapterFamily>(family: Family) {
  return {
    metadataKeys: [],
    decode: (chain: ChainDefinition, value: string) => ({
      kind: family,
      address: addressAdapters[family].validateAddress(value, chain, family)
    })
  }
}

const receiveTargetDecoders = {
  bitcoin: bitcoinReceiveTargetDecoder,
  evm: {
    metadataKeys: [],
    decode: (chain, value) => {
      try {
        return { kind: 'evm', address: addressAdapters.evm.validateAddress(value, chain, 'evm') }
      } catch {
        throw new Error('Active EVM receive Address is invalid')
      }
    }
  },
  near: singleSchemeReceiveTarget('near'),
  solana: singleSchemeReceiveTarget('solana')
} satisfies { [Family in ReceiveTargetFamily]: ReceiveTargetDecoder<Family> }

export function supportsAdditionalReceiveTargets(
  family: ChainDefinition['family']
): family is ReceiveTargetFamily {
  return Object.prototype.hasOwnProperty.call(receiveTargetDecoders, family)
}

export function decodeReceiveTarget(
  chain: ChainDefinition,
  target: Readonly<Record<string, unknown>>
): AdditionalReceiveTarget<object> {
  if (target.chainId !== chain.id || target.kind !== chain.family) {
    throw new Error('Invalid receive target chain')
  }
  if (!supportsAdditionalReceiveTargets(chain.family)) {
    throw new Error('Unsupported receive target kind')
  }
  const decoder = receiveTargetDecoders[chain.family]
  if (
    typeof target.address !== 'string' ||
    !hasExactKeys(target, ['chainId', 'kind', 'address', ...decoder.metadataKeys])
  ) {
    throw new Error('Receive target has invalid fields')
  }
  return decoder.decode(chain, target.address, target)
}
