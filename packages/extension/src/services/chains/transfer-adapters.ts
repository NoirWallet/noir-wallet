import { defineChainCapabilities } from '@/core/chains/registry/operations'
import type { TransactionAdapter } from '@/core/chains/contracts/transaction'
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

type Providers = typeof providers
type TransferContracts = {
  [Family in keyof Providers]: Providers[Family] extends {
    buildTransaction: infer Build extends (...args: never[]) => unknown
  }
    ? TransactionAdapter<Build>
    : never
}

export const transferAdapters = defineChainCapabilities(
  'transfer',
  providers satisfies TransferContracts
)
