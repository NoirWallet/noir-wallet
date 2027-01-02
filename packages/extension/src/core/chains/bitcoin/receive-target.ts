import type { ReceiveTargetDecoder } from '../contracts/receive-target'
import { BITCOIN_ADDRESS_POLICY } from './address-policy'
import { parseSupportedBitcoinAddress } from './discovery'

export const bitcoinReceiveTargetDecoder: ReceiveTargetDecoder<'bitcoin'> = {
  metadataKeys: ['addressType'],
  decode: (chain, value, target) => {
    const addressType = BITCOIN_ADDRESS_POLICY.importDiscovery.find(
      candidate => candidate.addressType === target.addressType
    )?.addressType
    if (!addressType) throw new Error('Unsupported Bitcoin address type')
    const address = parseSupportedBitcoinAddress(value, chain.id, addressType)
    return { kind: 'bitcoin', addressType, address }
  }
}
