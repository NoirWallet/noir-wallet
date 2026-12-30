import { inflateGasStationGas } from '@/infrastructure/chains/evm/evm-fee-tier'
import { assessCombinedSwapFee } from '@/core/services/rhea-swap/combined-swap-review'
import { parseTransactionId } from '@/core/transactions/domain'
import type { BackgroundEvmTransferRouter } from './evm-transfer-router'
import type { CombinedEvmSwap } from './combined-evm-swap'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from './confidential-funding-coordinator'
import type { RheaSwapService } from './rhea-swap-service'
import type { BackgroundNearTransferController } from './near-transfer-controller'
import type { createRheaSwapActions } from './rhea-swap-actions'
import { saveSwapApprovalContinuation } from './swap-approval-continuation'
import { readNearBalanceShortage } from '@/infrastructure/chains/near/near-rpc-client'
import type { GasStationFundingResult, GasStationFundingTask } from './gas-station-funding-task'

export class GasStationFundingLockedError extends Error {
  constructor() {
    super('Wallet is locked')
    this.name = 'GasStationFundingLockedError'
  }
}

export interface GasStationFundingContinuationDeps {
  readonly now: () => number
  readonly isUnlocked: () => Promise<boolean>
  readonly readActiveScope: () => Promise<{
    network: string
    keyDomainId: string
    accountId: string
  } | null>
  readonly router: () => BackgroundEvmTransferRouter | null
  readonly near: () => BackgroundNearTransferController | null
  readonly rhea: RheaSwapService | null
  readonly rheaActions: () => ReturnType<typeof createRheaSwapActions> | null
  readonly combined: CombinedEvmSwap | null
  readonly confidential: () => ConfidentialFundingCoordinator | null
  readonly openHardwareSignTab: (transactionId: string) => Promise<void>
  /** Resolves once the funded account can sign, which takes a moment when funding created it. */
  readonly waitForNearAccount: (accountId: string) => Promise<void>
}

function originHash(graph: {
  segments: readonly { role: string; evidence?: { transactionHash?: string } }[]
}) {
  return graph.segments.find(segment => segment.role === 'origin')?.evidence?.transactionHash
}

async function assertContinuationScope(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<void> {
  if (!(await deps.isUnlocked())) throw new GasStationFundingLockedError()
  const active = await deps.readActiveScope()
  if (
    !active ||
    active.network !== task.network ||
    active.keyDomainId !== task.keyDomainId ||
    active.accountId !== task.accountId
  ) {
    throw new GasStationFundingLockedError()
  }
}

async function approvePrepared(
  deps: GasStationFundingContinuationDeps,
  transactionId: string,
  fingerprint: string
) {
  const router = deps.router()
  if (!router) throw new Error('EVM transfers are unavailable')
  return router.approve(transactionId, fingerprint)
}

async function continueNearPublicSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'public-send') throw new Error('Invalid public send continuation')
  const near = deps.near()
  if (!near) throw new Error('NEAR transfers are unavailable')
  const continuation = task.continuation
  const prepare = () =>
    near.prepare(
      {
        assetId: continuation.assetId,
        recipient: continuation.recipient,
        amountRaw: continuation.amountRaw
      },
      undefined,
      {
        stationPaysGas: true,
        existingTransactionId: task.transactionId,
        existingSegmentId: task.segmentId
      }
    )
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !/insufficient/i.test(cause.message)) throw cause
    prepared = await prepare()
  }
  const signerId =
    prepared.review.summary.schema === 'near.transaction.v1' &&
    'signerId' in prepared.review.summary.fields
      ? prepared.review.summary.fields.signerId
      : null
  if (signerId !== continuation.sourceAddress) {
    await near.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await near.approve(
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  return {
    kind: 'public-send',
    transactionId: approved.graph.root.id,
    transactionHash: originHash(approved.graph),
    status: approved.status,
    graph: approved.graph
  }
}

async function continueNearPrivateSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'near-private-send') {
    throw new Error('Invalid private send continuation')
  }
  const near = deps.near()
  if (!near) throw new Error('NEAR transfers are unavailable')
  const continuation = task.continuation
  const prepare = () =>
    near.prepare(
      {
        kind: 'near-private-send',
        source: continuation.source,
        assetId: continuation.assetId,
        amountRaw: continuation.amountRaw,
        recipient: continuation.recipient,
        slippageTolerance: continuation.slippageTolerance,
        deadline: continuation.deadline,
        quote: continuation.quote
      },
      undefined,
      {
        stationPaysGas: true,
        existingTransactionId: task.transactionId,
        existingSegmentId: task.segmentId
      }
    )
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !/insufficient/i.test(cause.message)) throw cause
    prepared = await prepare()
  }
  const signerId =
    prepared.review.summary.schema === 'near.transaction.v1' &&
    'signerId' in prepared.review.summary.fields
      ? prepared.review.summary.fields.signerId
      : null
  if (signerId !== continuation.sourceAddress) {
    await near.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await near.approve(
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  return {
    kind: 'near-private-send',
    transactionId: approved.graph.root.id,
    transactionHash: originHash(approved.graph),
    status: approved.status,
    graph: approved.graph
  }
}

async function continuePublicSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'public-send') throw new Error('Invalid public send continuation')
  if (task.chainId.startsWith('near:')) return continueNearPublicSend(task, deps)
  const router = deps.router()
  if (!router) throw new Error('EVM transfers are unavailable')
  const continuation = task.continuation
  if (!continuation.feeSelection) throw new Error('Invalid public send continuation')
  const prepare = () =>
    router.prepare(
      {
        assetId: continuation.assetId,
        recipient: continuation.recipient,
        amountRaw: continuation.amountRaw
      },
      undefined,
      continuation.feeSelection,
      'main',
      undefined,
      undefined,
      task.transactionId,
      task.segmentId,
      true
    )
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !/insufficient/i.test(cause.message)) throw cause
    prepared = await prepare()
  }
  const summary = prepared.review.summary
  if (
    summary.schema !== 'evm.transaction.v1' ||
    summary.fields.from.toLowerCase() !== continuation.sourceAddress.toLowerCase()
  ) {
    await router.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await approvePrepared(
    deps,
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  if (approved.status === 'external-signature-required') {
    await deps.openHardwareSignTab(approved.transactionId)
    return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
  }
  return {
    kind: 'public-send',
    transactionId: approved.graph.root.id,
    transactionHash: originHash(approved.graph),
    status: approved.status
  }
}

async function continueConfidential(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'confidential')
    throw new Error('Invalid confidential continuation')
  const coordinator = deps.confidential()
  if (!coordinator) throw new Error('Shield funding is unavailable')
  const request = {
    ...task.continuation.request,
    reservedPlanId: task.continuation.planId,
    gasStationBuffer: true,
    ...(task.chainId.startsWith('near:') ? { stationPaysGas: true } : {})
  } as PrepareConfidentialFundingInput
  let review = await coordinator.prepare(request)
  if (review.phase !== 'prepared') review = await coordinator.prepare(request)
  if (review.phase !== 'prepared') {
    throw new Error('Transfer review could not be prepared. Try again.')
  }
  const plan = await coordinator.confirm(review.planId, review.payloadFingerprint)
  return {
    kind: 'confidential',
    planId: plan.planId,
    transactionId: plan.transactionId,
    phase: plan.phase
  }
}

async function continueNearSwap(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'swap') throw new Error('Invalid swap continuation')
  const actions = deps.rheaActions()
  const rhea = deps.rhea
  if (!actions || !rhea) throw new Error('Swap is unavailable')
  const continuation = task.continuation
  if (continuation.binding.expiresAt <= deps.now()) {
    throw new Error('The swap quote expired. Get a new quote.')
  }
  await rhea.readQuoteView(continuation.quoteHandle)
  await actions.cancel(continuation.quoteHandle).catch(() => {})
  const prepare = () =>
    actions.prepare(continuation.quoteHandle, continuation.binding, continuation.executionMode, {
      stationPaysGas: true
    })
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !readNearBalanceShortage(cause.message)) throw cause
    prepared = await prepare()
  }
  const confirmed = await actions.confirm(
    continuation.quoteHandle,
    prepared.review.payloadFingerprint,
    async () => {},
    { stationPaysGas: true }
  )
  const graph = 'graph' in confirmed ? confirmed.graph : undefined
  const transactionId =
    graph?.root.id ??
    ('transactionId' in confirmed ? confirmed.transactionId : continuation.quoteHandle)
  const transactionHash = graph
    ? originHash(graph)
    : 'sourceHash' in confirmed
      ? confirmed.sourceHash
      : 'submission' in confirmed
        ? confirmed.submission.sourceHash
        : undefined
  return {
    kind: 'swap',
    transactionId,
    transactionHash,
    status: 'broadcast'
  }
}

async function continueSwap(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'swap') throw new Error('Invalid swap continuation')
  if (task.continuation.sourceChainId.startsWith('near:')) return continueNearSwap(task, deps)
  const router = deps.router()
  const rhea = deps.rhea
  if (!router || !rhea) throw new Error('Swap is unavailable')
  const continuation = task.continuation
  if (!continuation.feeSelection) throw new Error('Invalid swap continuation')
  if (continuation.binding.expiresAt <= deps.now()) {
    throw new Error('The swap quote expired. Get a new quote.')
  }
  await rhea.readQuoteView(continuation.quoteHandle)
  const plan = await rhea.readEvmTransactionPlan(continuation.quoteHandle)
  const requiredApproval = plan.approval
    ? BigInt(
        await router.getTokenAllowance(
          continuation.sourceChainId,
          plan.approval.transaction.to,
          plan.approval.spender,
          continuation.sourceAddress,
          continuation.executionMode
        )
      ) >= BigInt(plan.approval.amountRaw)
      ? null
      : plan.approval
    : null

  const prepareSwap = async () => {
    const { transaction } = plan
    if (continuation.sourceAssetKind === 'native' && transaction.data === '0x') {
      return router.prepare(
        {
          assetId: continuation.sourceAssetId,
          recipient: transaction.to,
          amountRaw: transaction.value
        },
        undefined,
        continuation.feeSelection,
        continuation.executionMode,
        continuation.binding,
        undefined,
        task.transactionId,
        task.segmentId,
        true
      )
    }
    return router.prepareContractCall(
      {
        chainId: continuation.sourceChainId,
        contractAddress: transaction.to,
        valueRaw: transaction.value,
        calldata: transaction.data
      },
      continuation.feeSelection,
      continuation.binding,
      continuation.executionMode,
      undefined,
      undefined,
      task.transactionId,
      task.segmentId,
      true
    )
  }

  if (!requiredApproval) {
    const prepared = await prepareSwap()
    const approved = await approvePrepared(
      deps,
      prepared.graph.root.id,
      prepared.review.payloadFingerprint.digestHex
    )
    if (approved.status === 'external-signature-required') {
      await deps.openHardwareSignTab(approved.transactionId)
      return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
    }
    return {
      kind: 'swap',
      transactionId: approved.graph.root.id,
      transactionHash: originHash(approved.graph),
      status: approved.status
    }
  }

  if (continuation.approvalMode === 'unavailable') {
    throw new Error('This route requires a token approval that is unavailable.')
  }

  let swapPlan =
    continuation.allowCombinedApproval && continuation.approvalMode === 'combined' ? plan : null
  if (swapPlan?.transaction.value === '0') {
    swapPlan = await rhea.estimateEvmTransactionPlan(
      continuation.quoteHandle,
      plan.executionId,
      async () => undefined
    )
  }
  const approvalReview = await router.prepareContractCall(
    {
      chainId: continuation.sourceChainId,
      contractAddress: requiredApproval.transaction.to,
      valueRaw: requiredApproval.transaction.value,
      calldata: requiredApproval.transaction.data
    },
    continuation.feeSelection,
    undefined,
    continuation.executionMode,
    undefined,
    undefined,
    undefined,
    undefined,
    true
  )
  const summary = approvalReview.review.summary
  const combinedFee =
    swapPlan && summary.schema === 'evm.transaction.v1'
      ? assessCombinedSwapFee(swapPlan, summary.fields, continuation.nativeBalanceRaw, true)
      : null
  const combined =
    combinedFee?.kind === 'combined' && deps.combined
      ? {
          limit: combinedFee.limit,
          binding: continuation.binding,
          feeSelection: continuation.feeSelection
        }
      : null

  // CombinedEvmSwap.start signs the still-pending approval. Broadcasting it first
  // makes getPendingApproval return null and surfaces "Swap review is unavailable".
  if (combined && deps.combined) {
    await deps.combined.start({
      approvalId: approvalReview.graph.root.id,
      approvalFingerprint: approvalReview.review.payloadFingerprint.digestHex,
      binding: combined.binding,
      executionMode: continuation.executionMode,
      feeBudgetWei: (
        combined.limit.approvalFeeWei + inflateGasStationGas(combined.limit.swapFeeWei)
      ).toString(),
      feeSelection: combined.feeSelection,
      existingTransactionId: task.transactionId,
      existingSegmentId: task.segmentId,
      gasStationBuffer: true
    })
    return {
      kind: 'swap',
      // Combined progress is keyed by the approval transaction, not the Gas Station funding leg.
      transactionId: approvalReview.graph.root.id,
      status: 'approving',
      combined: true
    }
  }

  const approved = await approvePrepared(
    deps,
    approvalReview.graph.root.id,
    approvalReview.review.payloadFingerprint.digestHex
  )
  if (approved.status === 'external-signature-required') {
    if (continuation.approvalMode === 'hosted') {
      await saveSwapApprovalContinuation(
        {
          transactionId: approved.transactionId,
          network: task.network,
          walletId: task.keyDomainId,
          accountId: task.accountId,
          chainId: continuation.sourceChainId,
          token: requiredApproval.transaction.to,
          spender: requiredApproval.spender,
          owner: continuation.sourceAddress,
          amountRaw: requiredApproval.amountRaw,
          sourceAssetId: continuation.sourceAssetId,
          destinationAssetId: continuation.destinationAssetId,
          amountIn: continuation.amountIn,
          recipientAddress: continuation.recipientAddress,
          sourceMode: continuation.executionMode,
          destinationMode: continuation.destinationMode,
          customRecipient: continuation.customRecipient,
          quoteHandle: continuation.quoteHandle,
          ...(continuation.quoteRequestKey
            ? { quoteRequestKey: continuation.quoteRequestKey }
            : {}),
          ...(continuation.purpose ? { purpose: continuation.purpose } : {})
        },
        router,
        async () => {
          const active = await deps.readActiveScope()
          return {
            network: task.network,
            walletId: active?.keyDomainId ?? null,
            accountId: active?.accountId ?? null
          }
        }
      )
    }
    await deps.openHardwareSignTab(approved.transactionId)
    return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
  }

  const started = deps.now()
  let approvalConfirmed = false
  while (deps.now() - started < 60_000) {
    const allowance = await router.getTokenAllowance(
      continuation.sourceChainId,
      requiredApproval.transaction.to,
      requiredApproval.spender,
      continuation.sourceAddress,
      continuation.executionMode
    )
    if (BigInt(allowance) >= BigInt(requiredApproval.amountRaw)) {
      approvalConfirmed = true
      break
    }
    await new Promise(resolve => setTimeout(resolve, 2_500))
  }
  // A swap without its allowance reverts and wastes gas. Return the approval so the popup can keep
  // tracking it and ask for a new swap review once it confirms.
  if (!approvalConfirmed) {
    return {
      kind: 'swap',
      transactionId: approved.graph.root.id,
      transactionHash: originHash(approved.graph),
      status: approved.status,
      approvalPending: true
    }
  }
  const prepared = await prepareSwap()
  const swapApproved = await approvePrepared(
    deps,
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  if (swapApproved.status === 'external-signature-required') {
    await deps.openHardwareSignTab(swapApproved.transactionId)
    return { kind: 'awaiting-signature', transactionId: swapApproved.transactionId, family: 'evm' }
  }
  return {
    kind: 'swap',
    transactionId: swapApproved.graph.root.id,
    transactionHash: originHash(swapApproved.graph),
    status: swapApproved.status
  }
}

export async function continueGasStationFunding(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  await assertContinuationScope(task, deps)
  if (task.chainId.startsWith('near:')) {
    await deps.waitForNearAccount(task.recipient)
    // The wallet can lock or switch accounts during the wait.
    await assertContinuationScope(task, deps)
  }
  if (task.expiresAt <= deps.now()) {
    throw new Error('The reviewed transaction expired. Review it again.')
  }
  if (task.continuation.kind === 'public-send') return continuePublicSend(task, deps)
  if (task.continuation.kind === 'near-private-send') return continueNearPrivateSend(task, deps)
  if (task.continuation.kind === 'confidential') return continueConfidential(task, deps)
  return continueSwap(task, deps)
}

export function reservedEvmIds(id: string): { transactionId: string; segmentId: string } {
  return {
    transactionId: parseTransactionId(`transaction:evm:${id}`),
    segmentId: `segment:evm:${id}`
  }
}

export function reservedNearIds(id: string): { transactionId: string; segmentId: string } {
  return {
    transactionId: parseTransactionId(`transaction:near:${id}`),
    segmentId: `segment:near:${id}`
  }
}
