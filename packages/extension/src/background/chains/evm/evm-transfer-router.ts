import type { ChainId } from '@/core/chains/domain'
import { parseAssetId, parseChainId } from '@/core/chains/registry'
import {
  matchesFundedSend,
  matchesFundedSwap,
  type GasStationFundingTask
} from '@/core/gas-station/funding-task'
import {
  parseTransactionId,
  type TransactionAccountScope,
  type TransactionGraph
} from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import {
  parseEvmContractCallIntent,
  parseEvmTransferIntent,
  type EvmPendingTransferStore,
  type EvmFeeEstimate,
  type EvmReviewedFeeBudget,
  type PeaEvmExecutionAccount,
  type PendingEvmTransfer
} from '@/infrastructure/chains/evm'
import type {
  EvmTransferApprovalResult,
  EvmTransferSubmission
} from '@/services/chains/evm/evm-transfer-orchestrator'
import type { EvmNonceRecoveryState } from '@/core/chains/evm/runtime-contract'
import type {
  BackgroundEvmExternalSigningRequest,
  BackgroundEvmTransferReview,
  EvmTransferExecutionMode
} from './evm-transfer-controller'

export interface BackgroundEvmTransferRouteController {
  readonly estimateTransferFee: (
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionModeValue?: unknown,
    executionAccount?: PeaEvmExecutionAccount,
    stationPaysGasValue?: unknown
  ) => Promise<EvmFeeEstimate>
  readonly estimateContractCallFee: (
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionModeValue?: unknown,
    executionAccount?: PeaEvmExecutionAccount,
    stationPaysGasValue?: unknown
  ) => Promise<EvmFeeEstimate>
  readonly prepare: (
    intentValue: unknown,
    nearIntentsBindingValue?: unknown,
    feeTierValue?: unknown,
    executionModeValue?: unknown,
    executionAccount?: PeaEvmExecutionAccount,
    rheaSwapBindingValue?: unknown,
    debugRequestId?: string,
    ignoredPendingTransactionId?: string,
    existingTransactionId?: string,
    existingSegmentId?: string,
    gasStationBuffer?: boolean,
    stationPaysGas?: boolean
  ) => Promise<BackgroundEvmTransferReview>
  readonly prepareContractCall: (
    intentValue: unknown,
    feeTierValue?: unknown,
    rheaSwapBindingValue?: unknown,
    executionAccount?: PeaEvmExecutionAccount,
    executionModeValue?: unknown,
    debugRequestId?: string,
    reviewedFeeBudget?: EvmReviewedFeeBudget,
    ignoredPendingTransactionId?: string,
    existingTransactionId?: string,
    existingSegmentId?: string,
    gasStationBuffer?: boolean,
    stationPaysGas?: boolean
  ) => Promise<BackgroundEvmTransferReview>
  readonly getTokenAllowance: (
    token: string,
    spender: string,
    expectedOwner: string,
    executionModeValue?: unknown
  ) => Promise<string>
  readonly approve: (
    transactionIdValue: string,
    payloadFingerprint: string,
    authorizeInternalSigning?: () => Promise<void>
  ) => Promise<EvmTransferApprovalResult>
  readonly prepareCancel: (
    originalTransactionIdValue: string,
    executionModeValue?: unknown,
    feeSelectionValue?: unknown
  ) => Promise<BackgroundEvmTransferReview>
  readonly prepareSpeedUp: (
    originalTransactionIdValue: string,
    executionModeValue?: unknown,
    feeSelectionValue?: unknown
  ) => Promise<BackgroundEvmTransferReview>
  readonly estimateReplacementFee: (
    action: 'cancel' | 'speed-up',
    originalTransactionIdValue: string,
    executionModeValue?: unknown,
    feeSelectionValue?: unknown
  ) => Promise<EvmFeeEstimate>
  readonly getNonceRecovery: (executionModeValue?: unknown) => Promise<EvmNonceRecoveryState | null>
  readonly prepareNonceRecovery: (
    executionModeValue?: unknown,
    feeSelectionValue?: unknown
  ) => Promise<BackgroundEvmTransferReview>
  readonly getPendingApproval: (
    transactionIdValue: string
  ) => Promise<BackgroundEvmTransferReview | null>
  readonly getExternalSigningRequest: (
    transactionIdValue: string
  ) => Promise<BackgroundEvmExternalSigningRequest | null>
  readonly submitExternalSignature: (
    transactionIdValue: string,
    payloadFingerprint: string,
    signatureCborBase64: string
  ) => Promise<EvmTransferSubmission>
  readonly reject: (transactionIdValue: string) => Promise<TransactionGraph>
  readonly rejectForScope: (
    transactionIdValue: string,
    scope: TransactionAccountScope
  ) => Promise<TransactionGraph>
  readonly resumeBroadcast: (transactionIdValue: string) => Promise<EvmTransferSubmission>
  readonly cancelAwaitingApprovalsForScope: (scope: TransactionAccountScope) => Promise<number>
  readonly cancelAwaitingApprovalsExceptScope: (scope: TransactionAccountScope) => Promise<number>
  readonly clearPendingTransfers: () => Promise<number>
  readonly clearActivity: (
    expected: TransactionAccountScope,
    assertAvailable: () => Promise<void>
  ) => Promise<number>
  readonly cancelAllAwaitingApprovals: () => Promise<number>
}

type MaintenanceController = Pick<
  BackgroundEvmTransferRouteController,
  | 'cancelAwaitingApprovalsForScope'
  | 'cancelAwaitingApprovalsExceptScope'
  | 'clearPendingTransfers'
  | 'cancelAllAwaitingApprovals'
>

export interface BackgroundEvmTransferRouterOptions {
  readonly controllers: ReadonlyMap<ChainId, BackgroundEvmTransferRouteController>
  readonly pendingStore: EvmPendingTransferStore
  readonly transactions: TransactionRepository
}

function preparedChainId(pending: PendingEvmTransfer): ChainId | null {
  if (pending.phase === 'signed') return null
  return pending.prepared.chainId
}

function isResumeRecoveryMiss(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    error.message === 'Signed EVM transfer was not found' ||
    error.message === 'The active Account has no EVM ChainAccount' ||
    error.message === 'The active Account has not enabled this network'
  )
}

function resolveSignedGraphChainId(graph: TransactionGraph): ChainId {
  const originSegments = graph.segments.flatMap(segment =>
    segment.role === 'origin' && segment.target.kind === 'onchain' ? [segment.target] : []
  )
  if (originSegments.length !== 1) {
    throw new Error('Signed EVM transfer has an ambiguous origin chain')
  }
  const chain = parseChainId(originSegments[0].chainId)
  if (chain.namespace !== 'eip155') {
    throw new Error('Signed EVM transfer origin is not an EVM chain')
  }
  const senderChainId = graph.root.intent?.sender?.chainId
  const primaryAssetId = graph.root.intent?.primaryAmount?.assetId
  const feeAssetId = graph.root.intent?.feeLimit?.assetId
  const primaryAssetMatches =
    (graph.root.kind === 'contract-call' ||
      graph.root.kind === 'approve' ||
      graph.root.kind === 'cancel') &&
    primaryAssetId === undefined
      ? true
      : primaryAssetId !== undefined && parseAssetId(primaryAssetId).chainId === chain.id
  if (
    senderChainId !== chain.id ||
    !primaryAssetMatches ||
    feeAssetId === undefined ||
    parseAssetId(feeAssetId).chainId !== chain.id
  ) {
    throw new Error('Signed EVM transfer graph chain binding is invalid')
  }
  return chain.id
}

export class BackgroundEvmTransferRouter {
  private readonly controllers: ReadonlyMap<ChainId, BackgroundEvmTransferRouteController>
  private readonly maintenanceController: MaintenanceController

  constructor(private readonly options: BackgroundEvmTransferRouterOptions) {
    if (options.controllers.size === 0) {
      throw new Error('EVM transfer router requires at least one network controller')
    }
    this.controllers = new Map(options.controllers)
    this.maintenanceController = this.controllers.values().next().value as MaintenanceController
  }

  async estimateTransferFee(
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionMode: EvmTransferExecutionMode = 'main',
    stationPaysGasValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const intent = parseEvmTransferIntent(intentValue)
    const chainId = parseAssetId(intent.assetId).chainId
    const result = await this.requireController(chainId).estimateTransferFee(
      intent,
      feeSelectionValue,
      executionMode,
      undefined,
      stationPaysGasValue
    )
    if (result.chainId !== chainId)
      throw new Error('EVM fee estimate was returned by the wrong network controller')
    return result
  }

  async estimateContractCallFee(
    intentValue: unknown,
    feeSelectionValue?: unknown,
    executionMode: EvmTransferExecutionMode = 'main',
    stationPaysGasValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const intent = parseEvmContractCallIntent(intentValue)
    const result = await this.requireController(intent.chainId).estimateContractCallFee(
      intent,
      feeSelectionValue,
      executionMode,
      undefined,
      stationPaysGasValue
    )
    if (result.chainId !== intent.chainId)
      throw new Error('EVM fee estimate was returned by the wrong network controller')
    return result
  }

  async prepare(
    intentValue: unknown,
    nearIntentsBindingValue?: unknown,
    feeTierValue?: unknown,
    executionMode: EvmTransferExecutionMode = 'main',
    rheaSwapBindingValue?: unknown,
    debugRequestId?: string,
    existingTransactionId?: string,
    existingSegmentId?: string,
    gasStationBuffer?: boolean,
    stationPaysGas?: boolean
  ): Promise<BackgroundEvmTransferReview> {
    const intent = parseEvmTransferIntent(intentValue)
    const chainId = parseAssetId(intent.assetId).chainId
    const controller = this.requireController(chainId)
    const result = await controller.prepare(
      intent,
      nearIntentsBindingValue,
      feeTierValue,
      executionMode,
      undefined,
      rheaSwapBindingValue,
      debugRequestId,
      undefined,
      existingTransactionId,
      existingSegmentId,
      gasStationBuffer,
      stationPaysGas
    )
    if (result.review.chainId !== chainId) {
      throw new Error('Prepared EVM transfer was returned by the wrong network controller')
    }
    return result
  }

  async prepareContractCall(
    intentValue: unknown,
    feeTierValue?: unknown,
    rheaSwapBindingValue?: unknown,
    executionMode: EvmTransferExecutionMode = 'main',
    debugRequestId?: string,
    reviewedFeeBudget?: EvmReviewedFeeBudget,
    existingTransactionId?: string,
    existingSegmentId?: string,
    gasStationBuffer?: boolean,
    stationPaysGas?: boolean
  ): Promise<BackgroundEvmTransferReview> {
    const intent = parseEvmContractCallIntent(intentValue)
    const controller = this.requireController(intent.chainId)
    const result = await controller.prepareContractCall(
      intent,
      feeTierValue,
      rheaSwapBindingValue,
      undefined,
      executionMode,
      debugRequestId,
      reviewedFeeBudget,
      undefined,
      existingTransactionId,
      existingSegmentId,
      gasStationBuffer,
      stationPaysGas
    )
    if (result.review.chainId !== intent.chainId) {
      throw new Error('Prepared EVM contract call was returned by the wrong network controller')
    }
    return result
  }

  async getTokenAllowance(
    chainIdValue: string,
    token: string,
    spender: string,
    expectedOwner: string,
    executionMode: EvmTransferExecutionMode = 'main'
  ): Promise<string> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM allowance requires an EVM chain')
    return this.requireController(chain.id).getTokenAllowance(
      token,
      spender,
      expectedOwner,
      executionMode
    )
  }

  async getPendingApproval(
    transactionIdValue: string
  ): Promise<BackgroundEvmTransferReview | null> {
    const routed = await this.resolvePendingController(transactionIdValue)
    return routed?.controller.getPendingApproval(routed.transactionId) ?? null
  }

  async readPendingGraph(
    scope: TransactionAccountScope,
    id: string,
    fingerprint: string
  ): Promise<{ readonly graph: TransactionGraph; readonly expiresAt?: number } | null> {
    const transactionId = parseTransactionId(id)
    const pending = await this.options.pendingStore.get(transactionId)
    if (
      !pending ||
      pending.scope.keyDomainId !== scope.keyDomainId ||
      pending.scope.accountId !== scope.accountId ||
      (pending.phase !== 'signed' && pending.payloadFingerprint !== fingerprint)
    ) {
      return null
    }
    const graph = await this.options.pendingStore.getReviewGraph(transactionId)
    if (
      !graph ||
      graph.root.scope.keyDomainId !== scope.keyDomainId ||
      graph.root.scope.accountId !== scope.accountId
    ) {
      return null
    }
    return pending.phase === 'awaiting-approval'
      ? { graph, expiresAt: pending.expiresAt }
      : { graph }
  }

  async prepareCancel(
    chainIdValue: string,
    originalTransactionIdValue: string,
    executionMode: EvmTransferExecutionMode = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM cancel requires an EVM chain')
    const result = await this.requireController(chain.id).prepareCancel(
      originalTransactionIdValue,
      executionMode,
      feeSelectionValue
    )
    if (result.review.chainId !== chain.id) {
      throw new Error('Prepared EVM cancel was returned by the wrong network controller')
    }
    return result
  }

  async prepareSpeedUp(
    chainIdValue: string,
    originalTransactionIdValue: string,
    executionMode: EvmTransferExecutionMode = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM speed-up requires an EVM chain')
    const result = await this.requireController(chain.id).prepareSpeedUp(
      originalTransactionIdValue,
      executionMode,
      feeSelectionValue
    )
    if (result.review.chainId !== chain.id) {
      throw new Error('Prepared EVM speed-up was returned by the wrong network controller')
    }
    return result
  }

  async getNonceRecovery(
    chainIdValue: string,
    executionMode: EvmTransferExecutionMode = 'main'
  ): Promise<EvmNonceRecoveryState | null> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM nonce recovery requires an EVM chain')
    const state = await this.requireController(chain.id).getNonceRecovery(executionMode)
    if (state && state.chainId !== chain.id) {
      throw new Error('EVM nonce recovery returned the wrong chain')
    }
    return state
  }

  clearActivity(
    chainId: string,
    expected: TransactionAccountScope,
    assertAvailable: () => Promise<void>
  ): Promise<number> {
    return this.requireController(parseChainId(chainId).id).clearActivity(expected, assertAvailable)
  }

  async estimateReplacementFee(
    action: 'cancel' | 'speed-up',
    chainIdValue: string,
    originalTransactionIdValue: string,
    executionMode: EvmTransferExecutionMode = 'main',
    feeSelectionValue?: unknown
  ): Promise<EvmFeeEstimate> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM replacement requires an EVM chain')
    const estimate = await this.requireController(chain.id).estimateReplacementFee(
      action,
      originalTransactionIdValue,
      executionMode,
      feeSelectionValue
    )
    if (estimate.chainId !== chain.id)
      throw new Error('EVM replacement estimate has the wrong chain')
    return estimate
  }

  async prepareNonceRecovery(
    chainIdValue: string,
    executionMode: EvmTransferExecutionMode = 'main',
    feeSelectionValue?: unknown
  ): Promise<BackgroundEvmTransferReview> {
    const chain = parseChainId(chainIdValue)
    if (chain.namespace !== 'eip155') throw new Error('EVM nonce recovery requires an EVM chain')
    const result = await this.requireController(chain.id).prepareNonceRecovery(
      executionMode,
      feeSelectionValue
    )
    if (result.review.chainId !== chain.id) {
      throw new Error('Prepared EVM nonce recovery was returned by the wrong chain')
    }
    return result
  }

  async approve(
    transactionIdValue: string,
    payloadFingerprint: string,
    authorizeInternalSigning?: () => Promise<void>
  ): Promise<EvmTransferApprovalResult> {
    const routed = await this.requirePendingController(transactionIdValue)
    return routed.controller.approve(
      routed.transactionId,
      payloadFingerprint,
      authorizeInternalSigning
    )
  }

  async getExternalSigningRequest(
    transactionIdValue: string
  ): Promise<BackgroundEvmExternalSigningRequest | null> {
    const routed = await this.resolvePendingController(transactionIdValue)
    return routed?.controller.getExternalSigningRequest(routed.transactionId) ?? null
  }

  async submitExternalSignature(
    transactionIdValue: string,
    payloadFingerprint: string,
    signatureCborBase64: string
  ): Promise<EvmTransferSubmission> {
    const routed = await this.requirePendingController(transactionIdValue)
    return routed.controller.submitExternalSignature(
      routed.transactionId,
      payloadFingerprint,
      signatureCborBase64
    )
  }

  async reject(transactionIdValue: string): Promise<TransactionGraph> {
    const routed = await this.requirePendingController(transactionIdValue)
    return routed.controller.reject(routed.transactionId)
  }

  async rejectForScope(
    transactionIdValue: string,
    scope: TransactionAccountScope
  ): Promise<boolean> {
    const routed = await this.resolvePendingController(transactionIdValue)
    if (!routed) return false
    await routed.controller.rejectForScope(routed.transactionId, scope)
    return true
  }

  async recoverFundedTransfer(
    task: GasStationFundingTask
  ): Promise<EvmTransferApprovalResult | null> {
    const transactionId = parseTransactionId(task.transactionId)
    const pending = await this.options.pendingStore.get(transactionId)
    if (!pending) return null
    const graph = await this.options.pendingStore.getReviewGraph(transactionId)
    if (
      pending.scope.keyDomainId !== task.keyDomainId ||
      pending.scope.accountId !== task.accountId ||
      pending.segmentId !== task.segmentId ||
      graph?.root.id !== transactionId ||
      graph.root.scope.keyDomainId !== task.keyDomainId ||
      graph.root.scope.accountId !== task.accountId ||
      graph.segments.find(segment => segment.role === 'origin')?.id !== task.segmentId ||
      (!matchesFundedSend(task, graph) && !matchesFundedSwap(task, graph))
    ) {
      throw new Error('Pending EVM transfer does not match the funded action')
    }
    if (pending.phase === 'signed') return this.resumeBroadcast(transactionId)
    if (pending.phase === 'awaiting-approval') {
      if (graph.root.status !== 'prepared') throw new Error('EVM approval was interrupted')
      return null
    }
    const request = await this.getExternalSigningRequest(transactionId)
    if (!request || request.payloadFingerprint !== pending.payloadFingerprint) {
      throw new Error('Pending EVM hardware signing request changed')
    }
    return {
      status: 'external-signature-required',
      graph,
      transactionId,
      payloadFingerprint: request.payloadFingerprint,
      expiresAt: request.expiresAt
    }
  }

  async resumeBroadcast(transactionIdValue: string): Promise<EvmTransferSubmission> {
    const routed = await this.resolvePendingController(transactionIdValue)
    if (routed) {
      return routed.controller.resumeBroadcast(routed.transactionId)
    }
    // Pending deletion removes the stored scope, so recover through each chain controller.
    const transactionId = parseTransactionId(transactionIdValue)
    let unexpected: unknown
    for (const [chainId, controller] of this.controllers) {
      try {
        const submission = await controller.resumeBroadcast(transactionId)
        if (
          submission.status === 'broadcast' &&
          resolveSignedGraphChainId(submission.graph) === chainId
        ) {
          return submission
        }
      } catch (error) {
        // Another chain may lack this account or reject a graph it does not own.
        if (!isResumeRecoveryMiss(error)) unexpected = error
      }
    }
    if (unexpected instanceof Error) throw unexpected
    throw new Error('Pending EVM transfer was not found')
  }

  cancelAwaitingApprovalsForScope(
    scope: Parameters<MaintenanceController['cancelAwaitingApprovalsForScope']>[0]
  ): Promise<number> {
    return this.maintenanceController.cancelAwaitingApprovalsForScope(scope)
  }

  cancelAwaitingApprovalsExceptScope(
    scope: Parameters<MaintenanceController['cancelAwaitingApprovalsExceptScope']>[0]
  ): Promise<number> {
    return this.maintenanceController.cancelAwaitingApprovalsExceptScope(scope)
  }

  clearPendingTransfers(): Promise<number> {
    return this.maintenanceController.clearPendingTransfers()
  }

  cancelAllAwaitingApprovals(): Promise<number> {
    return this.maintenanceController.cancelAllAwaitingApprovals()
  }

  private async requirePendingController(transactionIdValue: string) {
    const routed = await this.resolvePendingController(transactionIdValue)
    if (!routed) throw new Error('Pending EVM transfer was not found')
    return routed
  }

  private async resolvePendingController(transactionIdValue: string): Promise<{
    readonly transactionId: string
    readonly controller: BackgroundEvmTransferRouteController
  } | null> {
    const transactionId = parseTransactionId(transactionIdValue)
    const pending = await this.options.pendingStore.get(transactionId)
    if (!pending) return null
    let chainId = preparedChainId(pending)
    if (chainId === null) {
      const graph =
        (await this.options.transactions.get(pending.scope, transactionId)) ??
        (await this.options.pendingStore.getReviewGraph(transactionId))
      if (!graph) throw new Error('Signed EVM transfer graph was not found')
      chainId = resolveSignedGraphChainId(graph)
    }
    return Object.freeze({ transactionId, controller: this.requireController(chainId) })
  }

  private requireController(chainId: ChainId): BackgroundEvmTransferRouteController {
    const controller = this.controllers.get(chainId)
    if (!controller) throw new Error('The selected EVM network is unavailable')
    return controller
  }
}
