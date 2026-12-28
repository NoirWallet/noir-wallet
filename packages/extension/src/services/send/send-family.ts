import { CHAIN_FAMILY_POLICY, type ChainFamily } from '@/config/multichain-feature-flags'
import type { transferAdapters } from '@/services/chains/transfer-adapters'
import type { TransferSubmission } from '@/services/chains/wallet-runtime-client'

export type SendFamily = {
  [Family in ChainFamily]: (typeof CHAIN_FAMILY_POLICY)[Family]['multichainSend'] extends true
    ? Family
    : never
}[ChainFamily]

export type SendSubmission = {
  [Family in SendFamily]: Readonly<{
    family: Family
    value: Extract<
      Awaited<ReturnType<(typeof transferAdapters)[Family]['sendTransaction']>>,
      TransferSubmission
    >
  }>
}[SendFamily]

export function isSendFamily(family: ChainFamily): family is SendFamily {
  return CHAIN_FAMILY_POLICY[family].multichainSend
}
