import type { DelegationState } from './protocol'

const STORAGE_PREFIX = 'evm-gas-payment:'
const RAW_AMOUNT = /^(0|[1-9][0-9]*)$/
const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export interface SponsoredGasSnapshot {
  readonly preVerificationGas: string
  readonly verificationGasLimit: string
  readonly callGasLimit: string
  readonly paymasterVerificationGasLimit: string
  readonly paymasterPostOpGasLimit: string
}

export interface SponsoredPendingRecord {
  readonly schemaVersion: 1
  readonly id: string
  readonly phase: 'review' | 'rejected' | 'signed' | 'submitted'
  readonly walletId: string
  readonly accountId: string
  readonly address: `0x${string}`
  readonly addressIndex: number
  readonly chainId: string
  readonly networkMode: 'mainnet' | 'testnet'
  readonly assetId: string
  readonly recipient: `0x${string}`
  readonly amountRaw: string
  readonly transferKind: 'native' | 'erc20'
  readonly transferToken?: `0x${string}`
  readonly feeTokenAssetId: string
  readonly feeTokenAddress: `0x${string}`
  readonly feeTokenSymbol: string
  readonly feeTokenDecimals: number
  readonly approveResetRequired: boolean
  readonly allowanceRaw: string
  readonly feeRaw: string
  readonly reviewedFeeCapRaw: string
  readonly callData: `0x${string}`
  readonly entryPointNonce: string
  readonly eoaNonce: string
  readonly delegationState: DelegationState
  readonly delegate?: `0x${string}`
  readonly authorizationRequired: boolean
  readonly gas: SponsoredGasSnapshot
  readonly maxFeePerGas: string
  readonly maxPriorityFeePerGas: string
  readonly paymaster: `0x${string}`
  readonly paymasterData: `0x${string}`
  readonly validUntil: string
  readonly validAfter: string
  readonly exchangeRate: string
  readonly postOpGas: string
  readonly payloadFingerprint: string
  readonly expiresAt: number
  readonly quotedAt: number
  readonly createdAt: number
  readonly replacedBy?: string
  readonly signedUserOperation?: Readonly<Record<string, unknown>>
  readonly userOperationHash?: string
  readonly segmentId?: string
  readonly submissionStatus?: 'broadcast' | 'signed-pending-broadcast'
}

export interface SponsoredReviewStore {
  get(id: string): Promise<SponsoredPendingRecord | null>
  put(record: SponsoredPendingRecord): Promise<void>
  reject(id: string, replacedBy?: string): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function raw(value: unknown): value is string {
  return typeof value === 'string' && RAW_AMOUNT.test(value)
}

function hex(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && HEX_DATA.test(value)
}

function address(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && ADDRESS.test(value)
}

function shortText(value: unknown, maximum = 256): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value
  )
}

function isFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseGas(value: unknown): SponsoredGasSnapshot | null {
  if (!isRecord(value)) return null
  if (
    !raw(value.preVerificationGas) ||
    !raw(value.verificationGasLimit) ||
    !raw(value.callGasLimit) ||
    !raw(value.paymasterVerificationGasLimit) ||
    !raw(value.paymasterPostOpGasLimit)
  ) {
    return null
  }
  return Object.freeze({
    preVerificationGas: value.preVerificationGas,
    verificationGasLimit: value.verificationGasLimit,
    callGasLimit: value.callGasLimit,
    paymasterVerificationGasLimit: value.paymasterVerificationGasLimit,
    paymasterPostOpGasLimit: value.paymasterPostOpGasLimit
  })
}

function parseWire(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!isRecord(value)) return null
  const wire: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(key)) return null
    if (typeof item === 'string') {
      if (item.length > 200_000) return null
      wire[key] = item
      continue
    }
    if (!isRecord(item)) return null
    const nested: Record<string, string> = {}
    for (const [nestedKey, nestedValue] of Object.entries(item)) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,40}$/.test(nestedKey) || typeof nestedValue !== 'string') {
        return null
      }
      if (nestedValue.length > 200) return null
      nested[nestedKey] = nestedValue
    }
    wire[key] = Object.freeze(nested)
  }
  return Object.freeze(wire)
}

/** Fail closed. A record that cannot be parsed is treated as absent and is never signed. */
export function parseSponsoredPendingRecord(value: unknown): SponsoredPendingRecord | null {
  if (!isRecord(value) || value.schemaVersion !== 1) return null
  const gas = parseGas(value.gas)
  const phase = value.phase
  const delegationState = value.delegationState
  if (
    !gas ||
    (phase !== 'review' && phase !== 'rejected' && phase !== 'signed' && phase !== 'submitted') ||
    (delegationState !== 'none' &&
      delegationState !== 'ours' &&
      delegationState !== 'other' &&
      delegationState !== 'contract') ||
    (value.networkMode !== 'mainnet' && value.networkMode !== 'testnet') ||
    (value.transferKind !== 'native' && value.transferKind !== 'erc20') ||
    !shortText(value.id, 128) ||
    !shortText(value.walletId) ||
    !shortText(value.accountId) ||
    !address(value.address) ||
    !timestamp(value.addressIndex) ||
    value.addressIndex > 2_147_483_647 ||
    !shortText(value.chainId, 32) ||
    !shortText(value.assetId) ||
    !address(value.recipient) ||
    !raw(value.amountRaw) ||
    !shortText(value.feeTokenAssetId) ||
    !address(value.feeTokenAddress) ||
    !shortText(value.feeTokenSymbol, 32) ||
    typeof value.feeTokenDecimals !== 'number' ||
    !Number.isInteger(value.feeTokenDecimals) ||
    value.feeTokenDecimals < 0 ||
    value.feeTokenDecimals > 255 ||
    typeof value.approveResetRequired !== 'boolean' ||
    typeof value.authorizationRequired !== 'boolean' ||
    !raw(value.allowanceRaw) ||
    !raw(value.feeRaw) ||
    !raw(value.reviewedFeeCapRaw) ||
    !hex(value.callData) ||
    !raw(value.entryPointNonce) ||
    !raw(value.eoaNonce) ||
    !raw(value.maxFeePerGas) ||
    !raw(value.maxPriorityFeePerGas) ||
    !address(value.paymaster) ||
    !hex(value.paymasterData) ||
    !raw(value.validUntil) ||
    !raw(value.validAfter) ||
    !raw(value.exchangeRate) ||
    !raw(value.postOpGas) ||
    !isFingerprint(value.payloadFingerprint) ||
    !timestamp(value.expiresAt) ||
    !timestamp(value.quotedAt) ||
    !timestamp(value.createdAt)
  ) {
    return null
  }
  if (value.transferKind === 'erc20' && !address(value.transferToken)) return null
  if (value.delegate !== undefined && !address(value.delegate)) return null
  if (value.replacedBy !== undefined && !shortText(value.replacedBy, 128)) return null
  const signedUserOperation =
    value.signedUserOperation === undefined ? undefined : parseWire(value.signedUserOperation)
  if (value.signedUserOperation !== undefined && !signedUserOperation) return null
  if (
    value.userOperationHash !== undefined &&
    (typeof value.userOperationHash !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(value.userOperationHash))
  ) {
    return null
  }
  if (value.segmentId !== undefined && !shortText(value.segmentId, 128)) return null
  if (
    value.submissionStatus !== undefined &&
    value.submissionStatus !== 'broadcast' &&
    value.submissionStatus !== 'signed-pending-broadcast'
  ) {
    return null
  }
  return Object.freeze({
    schemaVersion: 1,
    id: value.id,
    phase,
    walletId: value.walletId,
    accountId: value.accountId,
    address: value.address,
    addressIndex: value.addressIndex,
    chainId: value.chainId,
    networkMode: value.networkMode,
    assetId: value.assetId,
    recipient: value.recipient,
    amountRaw: value.amountRaw,
    transferKind: value.transferKind,
    ...(value.transferToken !== undefined && address(value.transferToken)
      ? { transferToken: value.transferToken }
      : {}),
    feeTokenAssetId: value.feeTokenAssetId,
    feeTokenAddress: value.feeTokenAddress,
    feeTokenSymbol: value.feeTokenSymbol,
    feeTokenDecimals: value.feeTokenDecimals,
    approveResetRequired: value.approveResetRequired,
    allowanceRaw: value.allowanceRaw,
    feeRaw: value.feeRaw,
    reviewedFeeCapRaw: value.reviewedFeeCapRaw,
    callData: value.callData,
    entryPointNonce: value.entryPointNonce,
    eoaNonce: value.eoaNonce,
    delegationState,
    ...(value.delegate !== undefined && address(value.delegate)
      ? { delegate: value.delegate }
      : {}),
    authorizationRequired: value.authorizationRequired,
    gas,
    maxFeePerGas: value.maxFeePerGas,
    maxPriorityFeePerGas: value.maxPriorityFeePerGas,
    paymaster: value.paymaster,
    paymasterData: value.paymasterData,
    validUntil: value.validUntil,
    validAfter: value.validAfter,
    exchangeRate: value.exchangeRate,
    postOpGas: value.postOpGas,
    payloadFingerprint: value.payloadFingerprint,
    expiresAt: value.expiresAt,
    quotedAt: value.quotedAt,
    createdAt: value.createdAt,
    ...(value.replacedBy !== undefined && shortText(value.replacedBy, 128)
      ? { replacedBy: value.replacedBy }
      : {}),
    ...(signedUserOperation ? { signedUserOperation } : {}),
    ...(typeof value.userOperationHash === 'string'
      ? { userOperationHash: value.userOperationHash.toLowerCase() }
      : {}),
    ...(value.segmentId !== undefined && shortText(value.segmentId, 128)
      ? { segmentId: value.segmentId }
      : {}),
    ...(value.submissionStatus === 'broadcast' ||
    value.submissionStatus === 'signed-pending-broadcast'
      ? { submissionStatus: value.submissionStatus }
      : {})
  })
}

export class MemorySponsoredReviewStore implements SponsoredReviewStore {
  private readonly records = new Map<string, SponsoredPendingRecord>()

  async get(id: string): Promise<SponsoredPendingRecord | null> {
    return this.records.get(id) ?? null
  }

  async put(record: SponsoredPendingRecord): Promise<void> {
    const parsed = parseSponsoredPendingRecord(record)
    if (!parsed) throw new Error('Invalid sponsored review')
    this.records.set(parsed.id, parsed)
  }

  async reject(id: string, replacedBy?: string): Promise<void> {
    const current = this.records.get(id)
    if (!current || current.phase === 'signed' || current.phase === 'submitted') return
    this.records.set(
      id,
      Object.freeze({
        ...current,
        phase: 'rejected',
        ...(replacedBy ? { replacedBy } : {})
      })
    )
  }
}

export class ChromeSessionSponsoredReviewStore implements SponsoredReviewStore {
  async get(id: string): Promise<SponsoredPendingRecord | null> {
    const stored = await chrome.storage.session.get(STORAGE_PREFIX + id)
    return parseSponsoredPendingRecord(stored[STORAGE_PREFIX + id])
  }

  async put(record: SponsoredPendingRecord): Promise<void> {
    const parsed = parseSponsoredPendingRecord(record)
    if (!parsed) throw new Error('Invalid sponsored review')
    await chrome.storage.session.set({ [STORAGE_PREFIX + parsed.id]: parsed })
  }

  async reject(id: string, replacedBy?: string): Promise<void> {
    const current = await this.get(id)
    if (!current || current.phase === 'signed' || current.phase === 'submitted') return
    await this.put(
      Object.freeze({
        ...current,
        phase: 'rejected',
        ...(replacedBy ? { replacedBy } : {})
      })
    )
  }
}
