import type { ChainDefinition, ChainFamily } from '@/core/chains/registry'
import {
  canSetupEvmPrivateAccount,
  getEvmExecutionCapabilities,
  isPrivateEvmAddress,
  privateIdentityKind
} from '@/core/chains/evm/execution-capability'
import { supportsNearPrivateExecution } from '@/core/chains/near/execution-capability'
import {
  hardwareSupportsChainFamily,
  type AccountExecutionSource
} from '@/core/wallet/execution-capability'
import type { Network } from '@/types'

export interface ExecutionAccount {
  readonly accountIndex: number
  readonly walletSource: NonNullable<AccountExecutionSource>
}

export type ExecutionMode = 'main' | 'private'
interface PrivateIdentityPolicy {
  readonly transfer: 'direct' | 'intent'
  kind(account: ExecutionAccount): 'derived' | 'bound' | 'unavailable'
  canSetup(account: ExecutionAccount, network: Network): boolean
  isAddress(value: unknown, addresses: readonly { value: string }[]): value is string
}

const policies: Partial<Record<ChainFamily, PrivateIdentityPolicy>> = {
  evm: {
    transfer: 'direct',
    kind: ({ walletSource }) => privateIdentityKind(walletSource),
    canSetup: ({ walletSource }, network) => canSetupEvmPrivateAccount(walletSource, network),
    isAddress: isPrivateEvmAddress
  },
  near: {
    transfer: 'intent',
    kind: account =>
      !supportsNearIdentity(account)
        ? 'unavailable'
        : account.walletSource.kind === 'hardware'
          ? 'bound'
          : 'derived',
    canSetup: supportsNearIdentity,
    isAddress: (value, addresses): value is string =>
      typeof value === 'string' &&
      /^[0-9a-f]{64}$/.test(value) &&
      !addresses.some(item => item.value === value)
  }
}

function supportsNearIdentity({ walletSource, accountIndex }: ExecutionAccount) {
  return supportsNearPrivateExecution(walletSource, accountIndex)
}

export function privateIdentityPolicy(chain: ChainDefinition) {
  const address = chain.capabilities.address
  return address.status === 'available' && address.privateIdentity === chain.family
    ? policies[chain.family]
    : undefined
}

export const unavailable = Object.freeze({
  transaction: false,
  personalSign: false,
  typedData: false,
  dapp: false,
  approval: false,
  combinedApproval: false
})

export function executionCapabilities(
  account: ExecutionAccount,
  chain: ChainDefinition,
  mode: ExecutionMode,
  network: Network,
  bound: boolean
) {
  const { signing, transaction } = chain.capabilities
  if (
    chain.network.kind !== network ||
    signing.status !== 'available' ||
    transaction.status !== 'available'
  )
    return unavailable
  const source = account.walletSource
  if (mode === 'private' && (!bound || !privateIdentityPolicy(chain)?.canSetup(account, network)))
    return unavailable
  if (
    source.kind === 'private-key' &&
    (source.chainFamily !== chain.namespace ||
      (chain.family === 'near' && account.accountIndex !== 0))
  )
    return unavailable
  if (source.kind === 'hardware' && !hardwareSupportsChainFamily(source, chain.family))
    return unavailable
  const evm =
    chain.family === 'evm' ? getEvmExecutionCapabilities(source, { network, mode, bound }) : null
  if (evm && !evm.transaction) return unavailable
  const personalSign = signing.messageFormats.includes('eip191') && (evm?.personalSign ?? true)
  const typedData = signing.messageFormats.includes('eip712') && (evm?.typedData ?? true)
  return Object.freeze({
    transaction: true,
    personalSign,
    typedData,
    dapp: evm?.dapp ?? typedData,
    approval: evm?.approval ?? typedData,
    combinedApproval: evm?.combinedApproval ?? (typedData && source.kind !== 'hardware')
  })
}
