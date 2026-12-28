import {
  ADAPTER_FAMILIES,
  CHAIN_FAMILY_POLICY,
  isChainFamilyEnabled,
  type ChainFamily,
  type ChainFeatureFlagValue
} from '@/config/multichain-feature-flags'
import type { AccountTransfer } from '@/services/chains'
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
      Awaited<ReturnType<AccountTransfer<Family>['sendTransaction']>>,
      TransferSubmission
    >
  }>
}[SendFamily]

export function isSendFamily(family: ChainFamily): family is SendFamily {
  return CHAIN_FAMILY_POLICY[family].multichainSend
}

export function isMultichainSendEnabled(flags: readonly ChainFeatureFlagValue[]): boolean {
  return ADAPTER_FAMILIES.some(
    family => isSendFamily(family) && isChainFamilyEnabled(family, flags)
  )
}
