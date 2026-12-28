import { defineChainCapabilities } from '@/core/chains/registry/operations'
import { bitcoinTransferCapability } from './bitcoin/bitcoin-transfer-capability'
import { evmTransferCapability } from './evm/evm-transfer-capability'
import { nearTransferCapability } from './near/near-transfer-capability'
import { solanaTransferCapability } from './solana/solana-transfer-capability'
import { zcashTransferCapability } from './zcash/zcash-transfer-capability'

export { evmTransferOperations } from './evm/evm-transfer-capability'

const providers = {
  evm: evmTransferCapability,
  bitcoin: bitcoinTransferCapability,
  solana: solanaTransferCapability,
  near: nearTransferCapability,
  zcash: zcashTransferCapability
}

export const transferAdapters: {
  readonly [Family in keyof typeof providers]: Readonly<
    (typeof providers)[Family] & { family: Family }
  >
} = defineChainCapabilities('transfer', providers)
