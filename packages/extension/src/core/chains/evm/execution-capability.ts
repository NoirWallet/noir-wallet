import { isDevelopmentBuild } from '@/config/build-channel'
import {
  getHardwareSigningCapabilities,
  type AccountExecutionSource
} from '@/core/wallet/execution-capability'
import type { Network } from '@/types/wallet'

export { requiresSigningInteraction } from '@/core/wallet/execution-capability'

function hasEvmSoftwareKey(source: AccountExecutionSource): boolean {
  return (
    source?.kind === 'software' ||
    (source?.kind === 'private-key' && source.chainFamily === 'eip155')
  )
}

export function supportsEvmPrivateExecution(source: AccountExecutionSource): boolean {
  return hasEvmSoftwareKey(source)
}

export function supportsHardwarePrivateAccount(source: AccountExecutionSource): boolean {
  return getHardwareSigningCapabilities(source).evm?.privateAccount === true
}

function hardwarePreviewEnabled(network: Network) {
  return network === 'mainnet' && isDevelopmentBuild()
}

export function canSetupEvmPrivateAccount(source: AccountExecutionSource, network: Network) {
  return (
    hasEvmSoftwareKey(source) || (network === 'mainnet' && supportsHardwarePrivateAccount(source))
  )
}

export function getEvmExecutionCapabilities(
  source: AccountExecutionSource,
  { network, mode, bound }: { network: Network; mode: 'main' | 'private'; bound: boolean }
) {
  const software = hasEvmSoftwareKey(source)
  const device = getHardwareSigningCapabilities(source).evm
  const preview = hardwarePreviewEnabled(network)
  const available =
    mode === 'main' || (mode === 'private' && bound && canSetupEvmPrivateAccount(source, network))
  const transaction = available && (software || device?.transaction === true)
  const enabled = (release: 'released' | 'development' | undefined) =>
    software || release === 'released' || (release === 'development' && preview)
  const contract = transaction && enabled(device?.contract)
  return Object.freeze({
    transaction,
    dapp: contract,
    personalSign: available && (software || device?.message === true),
    typedData: available && enabled(device?.typedData),
    approval: contract,
    combinedApproval: available && software
  })
}

export type EvmExecutionCapabilities = ReturnType<typeof getEvmExecutionCapabilities>

export function privateIdentityKind(source: AccountExecutionSource) {
  if (hasEvmSoftwareKey(source)) return 'derived'
  if (supportsHardwarePrivateAccount(source)) return 'bound'
  return 'unavailable'
}

export function supportsEvmConfidentialShield(source: AccountExecutionSource): boolean {
  return hasEvmSoftwareKey(source) || getHardwareSigningCapabilities(source).evm?.message === true
}

export function isPrivateEvmAddress(
  value: unknown,
  publicAddresses: readonly { readonly value: string }[]
): value is string {
  return (
    typeof value === 'string' &&
    /^0x[0-9a-fA-F]{40}$/.test(value) &&
    !publicAddresses.some(address => address.value.toLowerCase() === value.toLowerCase())
  )
}
