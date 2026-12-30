import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import type { Network } from '@/types'

/**
 * Public-address fingerprints for Incognito setup. Account deletion removes the
 * wallet-id confirmation, but this record stays so the same key can restore it.
 * Only the digest is stored.
 */
export const INCOGNITO_SETUP_RETENTION_STORAGE_KEY = 'incognito_setup_retention_v1'

const MAX_FINGERPRINTS = 512
const FINGERPRINT_HEX = /^[0-9a-f]{64}$/
const EMPTY_RETENTION: PersistedIncognitoSetupRetention = Object.freeze({
  schemaVersion: 1,
  fingerprints: Object.freeze([])
})

export interface PersistedIncognitoSetupRetention {
  readonly schemaVersion: 1
  readonly fingerprints: readonly string[]
}

export interface IncognitoSetupRetentionRepository {
  readonly read: () => Promise<unknown>
  readonly write: (value: PersistedIncognitoSetupRetention) => Promise<void>
  readonly clear: () => Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** EVM and NEAR Incognito addresses, normalized so mixed case hashes once. */
export function canonicalIncognitoPublicAddress(address: string): string | null {
  if (typeof address !== 'string' || address.trim() !== address) return null
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) return address.toLowerCase()
  if (/^[0-9a-fA-F]{64}$/.test(address)) return address.toLowerCase()
  return null
}

function fingerprintMaterial(network: Network, address: string): string | null {
  if (network !== 'mainnet' && network !== 'testnet') return null
  const canonical = canonicalIncognitoPublicAddress(address)
  if (!canonical) return null
  return `noir-incognito-setup-v1\n${network}\n${canonical}`
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  let hex = ''
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0')
  return hex
}

async function fingerprintAddresses(
  network: Network,
  addresses: readonly string[]
): Promise<readonly string[]> {
  const fingerprints: string[] = []
  for (const address of addresses) {
    const material = fingerprintMaterial(network, address)
    if (!material) continue
    const fingerprint = await sha256Hex(material)
    if (!fingerprints.includes(fingerprint)) fingerprints.push(fingerprint)
  }
  return fingerprints
}

export function decodePersistedIncognitoSetupRetention(
  value: unknown
): PersistedIncognitoSetupRetention {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.fingerprints) ||
    value.fingerprints.length > MAX_FINGERPRINTS
  ) {
    return EMPTY_RETENTION
  }
  const fingerprints = value.fingerprints
  if (
    fingerprints.some(item => typeof item !== 'string' || !FINGERPRINT_HEX.test(item)) ||
    new Set(fingerprints).size !== fingerprints.length
  ) {
    return EMPTY_RETENTION
  }
  return Object.freeze({
    schemaVersion: 1,
    fingerprints: Object.freeze([...fingerprints])
  })
}

function withFingerprints(
  current: PersistedIncognitoSetupRetention,
  fingerprints: readonly string[]
): PersistedIncognitoSetupRetention | null {
  const next = [...current.fingerprints]
  for (const fingerprint of fingerprints) {
    if (!FINGERPRINT_HEX.test(fingerprint) || next.includes(fingerprint)) continue
    if (next.length >= MAX_FINGERPRINTS) break
    next.push(fingerprint)
  }
  if (next.length === current.fingerprints.length) return null
  return Object.freeze({
    schemaVersion: 1,
    fingerprints: Object.freeze(next)
  })
}

export class IncognitoSetupRetention {
  constructor(private readonly repository: IncognitoSetupRetentionRepository) {}

  async remember(network: Network, addresses: readonly string[]): Promise<void> {
    const fingerprints = await fingerprintAddresses(network, addresses)
    if (fingerprints.length === 0) return
    const current = decodePersistedIncognitoSetupRetention(await this.repository.read())
    const next = withFingerprints(current, fingerprints)
    if (!next) return
    await this.repository.write(next)
  }

  async matches(network: Network, addresses: readonly string[]): Promise<boolean> {
    const fingerprints = await fingerprintAddresses(network, addresses)
    if (fingerprints.length === 0) return false
    const current = decodePersistedIncognitoSetupRetention(await this.repository.read())
    return fingerprints.some(fingerprint => current.fingerprints.includes(fingerprint))
  }

  clear(): Promise<void> {
    return this.repository.clear()
  }
}

export async function restoreRetainedIncognitoSetup(input: {
  readonly scope: DAppExecutionModeScope
  readonly addresses: readonly string[]
  readonly retention: Pick<IncognitoSetupRetention, 'matches'>
  readonly completePrivateSetup: (scope: DAppExecutionModeScope) => Promise<void>
}): Promise<boolean> {
  if (!(await input.retention.matches(input.scope.network, input.addresses))) return false
  await input.completePrivateSetup(input.scope)
  return true
}
