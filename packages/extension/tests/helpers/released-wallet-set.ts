import {
  loadActiveWalletSetForCapability,
  type LoadActiveReceiveWalletSetInput
} from '@/core/accounts/application/active-wallet-set'
import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import {
  hasCompleteChainCapabilities,
  type ReleaseGatedChainRegistry
} from '@/core/chains/registry'

export function loadReleasedWalletSet(input: {
  readonly repository: LoadActiveReceiveWalletSetInput['repository']
  readonly chainRegistry: ReleaseGatedChainRegistry
}) {
  return loadActiveWalletSetForCapability({
    ...input,
    isAvailable: hasCompleteChainCapabilities,
    sourceSupports: keySourceSupportsChainFamily
  })
}
