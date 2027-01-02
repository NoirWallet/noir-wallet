import type { Network } from '@/types'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import {
  parseRheaSwapTransactionBinding,
  type RheaSwapTransactionBinding,
  type TransactionGraph
} from '@/core/transactions/domain'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'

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
  | Readonly<{
      /** Funds the reviewed dApp transaction's gas only; signing stays with the approval. */
      kind: 'dapp-transaction'
      sourceAddress: string
      requiredNativeRaw: string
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
  /** Placeholder Activity record; dApp transactions keep the incoming top-up visible instead. */
  readonly activity?: GasStationFundingActivityIntent
  readonly createdAt: number
  readonly updatedAt: number
  readonly status: GasStationFundingStatus
  readonly gasStatus: string | null
  readonly gasRequestId: string | null
  /** Whether the gas request was already sent, so retries keep the idempotency key. */
  readonly gasSubmission?: 'sent' | 'not-accepted' | null
  /** Primary Station wallet recorded before the first send; retries must verify against it. */
  readonly signerKeyDomainId?: string | null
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
  | Readonly<{
      kind: 'dapp-transaction'
      status: 'funded'
    }>

export function gasStationFundingReference(taskId: string): string {
  return `${GAS_STATION_FUNDING_REFERENCE_PREFIX}${taskId}`
}

export function isFundingPlaceholder(task: GasStationFundingTask, graph: TransactionGraph) {
  const [origin] = graph.segments
  return (
    graph.root.id === task.transactionId &&
    graph.root.scope.keyDomainId === task.keyDomainId &&
    graph.root.scope.accountId === task.accountId &&
    graph.root.status === 'created' &&
    graph.segments.length === 1 &&
    origin.id === task.segmentId &&
    origin.role === 'origin' &&
    origin.target.kind === 'onchain' &&
    origin.target.chainId === task.chainId &&
    origin.status === 'created' &&
    !origin.evidence?.transactionHash &&
    origin.evidence?.externalReference === gasStationFundingReference(task.id)
  )
}

export function matchesFundedSend(task: GasStationFundingTask, graph: TransactionGraph): boolean {
  const send = task.continuation
  const { intent, scope } = graph.root
  const [origin] = graph.segments
  return (
    send.kind === 'public-send' &&
    graph.root.id === task.transactionId &&
    scope.keyDomainId === task.keyDomainId &&
    scope.accountId === task.accountId &&
    graph.root.kind === 'transfer' &&
    !graph.root.relation &&
    graph.segments.length === 1 &&
    origin.id === task.segmentId &&
    origin.role === 'origin' &&
    origin.target.kind === 'onchain' &&
    origin.target.chainId === task.chainId &&
    !intent?.protocol &&
    intent?.primaryAmount?.assetId === send.assetId &&
    intent.primaryAmount.amountRaw === send.amountRaw &&
    intent.sender?.chainId === task.chainId &&
    intent.recipient?.chainId === task.chainId &&
    intent.sender.address.toLowerCase() === send.sourceAddress.toLowerCase() &&
    intent.recipient.address.toLowerCase() === send.recipient.toLowerCase()
  )
}

export function matchesFundedSwap(task: GasStationFundingTask, graph: TransactionGraph): boolean {
  const { continuation } = task
  const binding = graph.root.intent?.protocol
  return (
    continuation.kind === 'swap' &&
    binding?.provider === 'rhea-cross-chain-dex' &&
    binding.quoteHandle === continuation.quoteHandle &&
    binding.origin.chainId === task.chainId &&
    JSON.stringify(parseRheaSwapTransactionBinding(binding)) ===
      JSON.stringify(parseRheaSwapTransactionBinding(continuation.binding))
  )
}

export function recoverFundedSubmission(
  task: GasStationFundingTask,
  graph: TransactionGraph
): GasStationFundingResult {
  const { scope } = graph.root
  const swap = matchesFundedSwap(task, graph)
  const origins = graph.segments.filter(segment => segment.role === 'origin')
  const batch = swap && chainFamilyForId(task.chainId) === 'near'
  if (
    (!batch && (graph.root.id !== task.transactionId || origins[0]?.id !== task.segmentId)) ||
    scope.keyDomainId !== task.keyDomainId ||
    scope.accountId !== task.accountId ||
    graph.root.status === 'failed' ||
    !origins.length ||
    origins.some(
      origin =>
        origin.target.kind !== 'onchain' ||
        origin.target.chainId !== task.chainId ||
        !origin.evidence?.transactionHash ||
        !['signed', 'broadcast', 'confirming', 'final'].includes(origin.status)
    )
  ) {
    throw new Error('Funded transaction recovery data is unavailable')
  }
  const result = {
    transactionId: graph.root.id,
    transactionHash: origins[0].evidence?.transactionHash,
    status: origins.some(origin => origin.status === 'signed')
      ? 'signed-pending-broadcast'
      : 'broadcast'
  }
  if (matchesFundedSend(task, graph)) {
    return { ...result, kind: 'public-send', graph }
  }
  if (swap) return { ...result, kind: 'swap' }
  throw new Error('Funded transaction does not match the reviewed action')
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
      task.continuation.kind === 'dapp-transaction' ||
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
  const continuation = task.continuation as { kind?: unknown } | null | undefined
  const isDappTransaction =
    !!continuation && typeof continuation === 'object' && continuation.kind === 'dapp-transaction'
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
    // Only dApp transactions may skip their placeholder Activity record.
    (isDappTransaction || (!!task.activity && typeof task.activity === 'object')) &&
    (task.gasSubmission === undefined ||
      task.gasSubmission === null ||
      task.gasSubmission === 'sent' ||
      task.gasSubmission === 'not-accepted') &&
    (task.signerKeyDomainId === undefined ||
      task.signerKeyDomainId === null ||
      typeof task.signerKeyDomainId === 'string') &&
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

export interface GasStationFundingStartInput {
  readonly chainId: string
  readonly chain: string
  readonly recipient: string
  readonly amount: string
  readonly intentKey: string
  readonly expiresAt: number
  readonly continuation: GasStationFundingContinuation
  /** Placeholder Activity record; omitted by dApp transactions. */
  readonly activity?: GasStationFundingActivityIntent
}

export type NearGasStationFundingAction =
  | Readonly<{ kind: 'rhea-swap'; quoteHandle: string }>
  | Readonly<{ kind: 'near-transfer'; transactionId: string }>
  | Readonly<{ kind: 'confidential-plan'; planId: string }>
  | Readonly<{ kind: 'dapp-transaction'; requestId: string }>

export interface NearGasStationFundingResult {
  readonly amountRaw: string
  readonly gasAmountRaw: string
  readonly sourceAddress: string
  readonly accountActive: boolean
}
