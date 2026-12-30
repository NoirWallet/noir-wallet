import type { Network } from '@/types'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'

export interface GasStationConfidentialFundingRequest {
  readonly purpose?: string
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly operation: 'deposit' | 'withdraw' | 'cluster' | 'swap' | 'confidential-transfer'
  readonly sourceDomain: 'public' | 'private' | 'shield'
  readonly destinationDomain: 'public' | 'private' | 'shield'
  readonly source: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    amountRaw: string
  }>
  readonly destination: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
  }>
  readonly slippageBps: number
  readonly externalRecipient?: string
  readonly feeTier?: string
  readonly feeSelection?: EvmFeeSelection
  readonly dedupKey?: string
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
}

export const GAS_STATION_FUNDING_TASKS_KEY = 'gas_station_funding_tasks_v1'
export const GAS_STATION_FUNDING_ALARM = 'gas-station-funding'
export const GAS_STATION_FUNDING_REFERENCE_PREFIX = 'gas-station-funding:'

export type GasStationFundingStatus =
  | 'funding'
  | 'submitting'
  | 'awaiting-signature'
  | 'completed'
  | 'failed'

export type GasStationFundingContinuation =
  | Readonly<{
      kind: 'public-send'
      assetId: string
      recipient: string
      amountRaw: string
      feeSelection?: EvmFeeSelection
      sourceAddress: string
    }>
  | Readonly<{
      kind: 'near-private-send'
      source: 'main' | 'incognito'
      assetId: string
      amountRaw: string
      recipient: string
      slippageTolerance: number
      deadline: string
      quote: unknown
      sourceAddress: string
    }>
  | Readonly<{
      kind: 'swap'
      quoteHandle: string
      binding: RheaSwapTransactionBinding
      executionMode: 'main' | 'private'
      feeSelection?: EvmFeeSelection
      allowCombinedApproval: boolean
      approvalMode: 'unavailable' | 'separate' | 'combined' | 'hosted'
      sourceChainId: string
      sourceAssetId: string
      sourceAddress: string
      sourceAssetKind: 'native' | 'token'
      nativeBalanceRaw: string
      amountIn: string
      destinationAssetId: string
      recipientAddress: string
      destinationMode: 'main' | 'private'
      customRecipient: boolean
      quoteRequestKey?: string
      purpose?: 'public-private-send'
    }>
  | Readonly<{
      kind: 'confidential'
      request: GasStationConfidentialFundingRequest
      planId: string
    }>

export interface GasStationFundingActivityIntent {
  readonly kind: 'transfer' | 'swap' | 'shield' | 'withdraw'
  readonly senderAddress: string
  readonly recipientAddress: string
  readonly recipientChainId: string
  readonly assetId: string
  readonly amountRaw: string
  readonly feeAssetId: string
  readonly feeLimitRaw: string
}

export interface GasStationFundingTask {
  readonly id: string
  readonly idempotencyKey: string
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly unlockEpoch: string
  readonly chainId: string
  readonly chain: string
  readonly recipient: string
  readonly amount: string
  readonly intentKey: string
  readonly expiresAt: number
  readonly transactionId: string
  readonly segmentId: string
  readonly continuation: GasStationFundingContinuation
  readonly activity: GasStationFundingActivityIntent
  readonly createdAt: number
  readonly updatedAt: number
  readonly status: GasStationFundingStatus
  readonly gasStatus: string | null
  readonly gasRequestId: string | null
  readonly gasTxHash?: string | null
  readonly error: string | null
  readonly result: GasStationFundingResult | null
}

export type GasStationFundingResult =
  | Readonly<{
      kind: 'public-send' | 'near-private-send'
      transactionId: string
      transactionHash?: string
      status: string
      graph?: unknown
    }>
  | Readonly<{
      kind: 'swap'
      transactionId: string
      transactionHash?: string
      status: string
      combined?: boolean
      /** `transactionId` is a broadcast approval whose allowance has not confirmed; no swap was sent. */
      approvalPending?: boolean
    }>
  | Readonly<{
      kind: 'confidential'
      planId: string
      transactionId: string
      phase: string
    }>
  | Readonly<{
      kind: 'awaiting-signature'
      transactionId: string
      family: 'evm'
    }>

export function gasStationFundingReference(taskId: string): string {
  return `${GAS_STATION_FUNDING_REFERENCE_PREFIX}${taskId}`
}

const HIDDEN_GAS_FUNDING_STATUSES = new Set(['submitting', 'awaiting-signature', 'completed'])

/** Incoming Gas Station top-ups that belong to an in-flight or completed funded action. */
export function gasStationFundingIncomingHashes(
  tasks: readonly GasStationFundingTask[],
  scope: { readonly keyDomainId: string; readonly accountId: string }
): readonly { readonly chainId: string; readonly hash: string }[] {
  const hashes: { chainId: string; hash: string }[] = []
  for (const task of tasks) {
    if (
      task.keyDomainId !== scope.keyDomainId ||
      task.accountId !== scope.accountId ||
      !HIDDEN_GAS_FUNDING_STATUSES.has(task.status) ||
      typeof task.gasTxHash !== 'string' ||
      !task.gasTxHash
    ) {
      continue
    }
    hashes.push({ chainId: task.chainId, hash: task.gasTxHash })
  }
  return hashes
}

export function isGasStationFundingTask(value: unknown): value is GasStationFundingTask {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const task = value as Partial<GasStationFundingTask>
  return (
    typeof task.id === 'string' &&
    typeof task.idempotencyKey === 'string' &&
    (task.network === 'mainnet' || task.network === 'testnet') &&
    typeof task.keyDomainId === 'string' &&
    typeof task.accountId === 'string' &&
    typeof task.unlockEpoch === 'string' &&
    typeof task.chainId === 'string' &&
    typeof task.chain === 'string' &&
    typeof task.recipient === 'string' &&
    typeof task.amount === 'string' &&
    typeof task.intentKey === 'string' &&
    typeof task.expiresAt === 'number' &&
    typeof task.transactionId === 'string' &&
    typeof task.segmentId === 'string' &&
    !!task.continuation &&
    typeof task.continuation === 'object' &&
    !!task.activity &&
    typeof task.activity === 'object' &&
    typeof task.createdAt === 'number' &&
    typeof task.updatedAt === 'number' &&
    (task.gasTxHash === undefined ||
      task.gasTxHash === null ||
      typeof task.gasTxHash === 'string') &&
    (task.status === 'funding' ||
      task.status === 'submitting' ||
      task.status === 'awaiting-signature' ||
      task.status === 'completed' ||
      task.status === 'failed')
  )
}

export async function readGasStationFundingTasks(
  storage: Pick<typeof chrome.storage.local, 'get'> = chrome.storage.local
): Promise<GasStationFundingTask[]> {
  const stored = await storage.get(GAS_STATION_FUNDING_TASKS_KEY)
  const value = stored[GAS_STATION_FUNDING_TASKS_KEY]
  if (!Array.isArray(value)) return []
  return value.filter(isGasStationFundingTask).map(task => {
    const prior = task.continuation
    if (prior.kind !== 'swap' || prior.approvalMode !== undefined) return task
    const approvalMode =
      'isHardwareWallet' in prior && prior.isHardwareWallet === false
        ? 'combined'
        : 'isLedgerWallet' in prior && prior.isLedgerWallet === true
          ? 'hosted'
          : 'unavailable'
    return { ...task, continuation: { ...prior, approvalMode } }
  })
}

export async function writeGasStationFundingTasks(
  tasks: readonly GasStationFundingTask[],
  storage: Pick<typeof chrome.storage.local, 'set'> = chrome.storage.local
): Promise<void> {
  await storage.set({ [GAS_STATION_FUNDING_TASKS_KEY]: tasks })
}
