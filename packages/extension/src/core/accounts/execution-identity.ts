import type { ChainDefinition, ChainFamily } from '@/core/chains/registry'
import { matchesWalletNetwork } from '@/core/chains/registry/capabilities'
import { privateKeyAdapterFamily } from '@/config/multichain-feature-flags'
import {
  canSetupEvmPrivateAccount,
  getEvmExecutionCapabilities,
  isPrivateEvmAddress,
  privateIdentityKind
} from '@/core/chains/evm/execution-capability'
import { nearPrivateIdentityKind } from '@/core/chains/near/execution-capability'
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
    kind: ({ walletSource, accountIndex }) => nearPrivateIdentityKind(walletSource, accountIndex),
    canSetup: ({ walletSource, accountIndex }) =>
      nearPrivateIdentityKind(walletSource, accountIndex) !== 'unavailable',
    isAddress: (value, addresses): value is string =>
      typeof value === 'string' &&
      /^[0-9a-f]{64}$/.test(value) &&
      !addresses.some(item => item.value === value)
  }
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
    !matchesWalletNetwork(chain.network.kind, network) ||
    signing.status !== 'available' ||
    transaction.status !== 'available'
  )
    return unavailable
  const source = account.walletSource
  if (mode === 'private' && (!bound || !privateIdentityPolicy(chain)?.canSetup(account, network)))
    return unavailable
  if (
    source.kind === 'private-key' &&
    (privateKeyAdapterFamily(source.chainFamily) !== chain.family ||
      source.chainFamily !== chain.namespace ||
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
  const nearPrivateDapp = signing.messageFormats.includes('nep413') && mode === 'private'
  return Object.freeze({
    transaction: true,
    personalSign,
    typedData,
    dapp: evm?.dapp ?? (nearPrivateDapp || typedData),
    approval: evm?.approval ?? typedData,
    combinedApproval: evm?.combinedApproval ?? (typedData && source.kind !== 'hardware')
  })
}

export type NearDAppSigningKind =
  | 'near-transaction'
  | 'pea-near-transaction'
  | 'near-nep413-message'
  | 'pea-near-message'

export interface NearDAppExecutionIdentity {
  readonly mode: ExecutionMode
  readonly address: string
  readonly publicKey: string
  readonly signingKind: NearDAppSigningKind
  readonly revision: number
}

export function nearDAppTransactionSigningKind(
  mode: ExecutionMode
): Extract<NearDAppSigningKind, 'near-transaction' | 'pea-near-transaction'> {
  return mode === 'private' ? 'pea-near-transaction' : 'near-transaction'
}

export function nearDAppMessageSigningKind(
  mode: ExecutionMode
): Extract<NearDAppSigningKind, 'near-nep413-message' | 'pea-near-message'> {
  return mode === 'private' ? 'pea-near-message' : 'near-nep413-message'
}
