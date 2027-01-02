import { defineChainCapabilities } from '@/core/chains/registry/operations'
import { bitcoinDAppSigning } from './bitcoin/bitcoin-dapp-signing'
import { evmDAppSigning } from './evm/evm-dapp-signing'
import { nearDAppSigning } from './near/near-dapp-signing'
import { solanaDAppSigning } from './solana/solana-dapp-signing'
import { zcashDAppSigning } from './zcash/zcash-dapp-signing'

export const dappSigningAdapters = defineChainCapabilities('signing', {
  zcash: zcashDAppSigning,
  evm: evmDAppSigning,
  bitcoin: bitcoinDAppSigning,
  near: nearDAppSigning,
  solana: solanaDAppSigning
})
