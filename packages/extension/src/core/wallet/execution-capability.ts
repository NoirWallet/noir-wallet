import type { ChainFamily } from '@/core/chains/registry'
import { parseNearAnyPublicKey } from '@/core/chains/near'
import type { HardwareCredentialMetadata, KeyDomainSource } from '@/core/keyring/domain'
import { hardwareOperations, type DeviceFacts } from '@/core/keyring/domain/hardware-capabilities'
import { readHardwarePrincipal } from '@/core/keyring/domain/hardware-credential'
import type { DAppExecutionMode } from '@/core/dapp/dapp-execution-mode'
import type { KeySource } from '@/types/wallet'
import { isZcashHardwareKeySource } from './hardware-wallet-data'

export type AccountExecutionSource =
  | KeyDomainSource
  | Readonly<{
      kind: 'hardware'
      hardware?: HardwareCredentialMetadata
      confidentialPrincipal?: 'evm' | 'near'
    }>
  | null
  | undefined

type HardwareSource =
  | Extract<KeyDomainSource, { kind: 'hardware' }>
  | Readonly<{
      kind: 'hardware'
      hardware?: DeviceFacts
      confidentialPrincipal?: 'evm' | 'near'
    }>

function hardwareMetadata(source: HardwareSource): DeviceFacts | undefined {
  return 'vendor' in source ? source : source.hardware
}

export function hardwareSupportsAddressFamily(
  source: HardwareSource,
  family: ChainFamily
): boolean {
  return hardwareOperations(hardwareMetadata(source), family) !== undefined
}

export function hardwareSupportsChainFamily(source: HardwareSource, family: ChainFamily): boolean {
  return hardwareOperations(hardwareMetadata(source), family)?.transaction === true
}

export function supportsNativeMessage(source: KeyDomainSource, family: 'near' | 'solana') {
  if (source.kind === 'hardware') return hardwareOperations(source, family)?.message === true
  return source.kind === 'software' || source.chainFamily === family
}

export function supportsNearDelegateAction(input: {
  readonly mode: DAppExecutionMode
  readonly source: KeyDomainSource
  readonly publicKey: string | undefined
  readonly permissionKind: string | undefined
}): boolean {
  if (input.mode !== 'main') return false
  if (input.source.kind === 'hardware') {
    if (hardwareOperations(input.source, 'near')?.delegateAction !== true) return false
  } else if (
    input.source.kind !== 'software' &&
    !(input.source.kind === 'private-key' && input.source.chainFamily === 'near')
  ) {
    return false
  }
  if (input.permissionKind !== 'full-access' || input.publicKey === undefined) return false
  try {
    const scheme = parseNearAnyPublicKey(input.publicKey).scheme
    return scheme === 'ed25519' || scheme === 'ml-dsa-65'
  } catch {
    return false
  }
}

export function requiresSigningInteraction(source: AccountExecutionSource): boolean {
  return source?.kind === 'hardware'
}

function signingCapabilities(device: DeviceFacts | undefined) {
  return Object.freeze({
    evm: hardwareOperations(device, 'evm'),
    zcash: hardwareOperations(device, 'zcash')?.transaction === true,
    nearMessage: hardwareOperations(device, 'near')?.message === true
  })
}

export function getHardwareSigningCapabilities(source: AccountExecutionSource) {
  return signingCapabilities(source?.kind === 'hardware' ? hardwareMetadata(source) : undefined)
}

export function getHardwareShieldCapabilities(
  source: HardwareSource | Readonly<{ kind: 'software' | 'hardware' }>
) {
  const device = 'vendor' in source || 'hardware' in source ? hardwareMetadata(source) : undefined
  const signing = signingCapabilities(device)
  const principal = 'confidentialPrincipal' in source ? source.confidentialPrincipal : undefined
  return {
    storedPrincipal: readHardwarePrincipal(device, principal),
    near: signing.nearMessage,
    evm: ('hardware' in source || 'firmwareProfile' in source) && signing.evm?.message === true
  }
}

export function supportsNativeZecViewerAuthorization(source: AccountExecutionSource): boolean {
  if (source?.kind !== 'hardware') return false
  const device = getHardwareSigningCapabilities(source)
  if (!device.zcash) return false
  const evm = device.evm?.typedData === 'released'
  if (source.confidentialPrincipal === 'evm') return evm
  if (source.confidentialPrincipal === 'near') return device.nearMessage
  return evm || device.nearMessage
}

export function getAccountExecutionCapabilities(
  source: AccountExecutionSource,
  legacy?: KeySource
) {
  const vendor = source?.kind === 'hardware' ? hardwareMetadata(source)?.vendor : undefined
  const device = getHardwareSigningCapabilities(source)
  const keySource = isZcashHardwareKeySource(vendor) ? vendor : (source?.kind ?? legacy)
  return Object.freeze({
    interactionRequired: requiresSigningInteraction(source) || isZcashHardwareKeySource(legacy),
    enableNetworks: keySource === 'software',
    preferSelectedNetwork: keySource === 'private-key',
    allowUnsplitBalance: source?.kind === 'private-key' || source?.kind === 'hardware',
    zcash: Object.freeze({
      keySource: keySource === 'hardware' ? undefined : keySource,
      messageSigning: keySource === 'software',
      supported: source?.kind === 'software' || device.zcash,
      bonsai: keySource === 'software',
      restrictedDestinations: supportsNativeZecViewerAuthorization(source)
    })
  })
}
