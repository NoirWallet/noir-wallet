import { parseTransactionGraph } from './parsing'
import type {
  TransactionAccountScope,
  TransactionGraph,
  TransactionIntentSnapshot,
  TransactionRoot,
  TransactionSegment
} from './transaction'
import type { TransactionId, TransactionSegmentId } from './identity'
import {
  assertNearIntentsTransferBinding,
  getTransactionProtocolIntentKind,
  parseRheaSwapTransactionBinding,
  type NearIntentsTransactionBinding,
  type RheaSwapTransactionBinding,
  type TransactionProtocolBinding
} from './protocol'

export interface NearIntentsGraphSegmentIds {
  readonly relay: TransactionSegmentId
  readonly destination: TransactionSegmentId
  readonly refund: TransactionSegmentId
}

export type RheaSwapGraphSegmentIds = NearIntentsGraphSegmentIds

interface SignedGraphInput {
  readonly transactionId: TransactionId
  readonly scope: TransactionAccountScope
  readonly binding: RheaSwapTransactionBinding
  readonly segmentIds: RheaSwapGraphSegmentIds
  readonly now: number
}

interface SingleOriginInput extends SignedGraphInput {
  readonly segmentIds: RheaSwapGraphSegmentIds & { readonly origin: TransactionSegmentId }
}

function orderedSegmentIds(
  origins: readonly TransactionSegmentId[],
  ids: NearIntentsGraphSegmentIds
) {
  return [...origins, ids.relay, ids.destination, ids.refund]
}

function rheaAmounts(binding: RheaSwapTransactionBinding) {
  return {
    primaryAmount: {
      assetId: binding.origin.assetId,
      amountRaw: binding.originAmountRaw
    },
    counterAmount: {
      assetId: binding.destination.assetId,
      amountRaw: binding.destination.expectedAmountRaw,
      ...(binding.destination.metadata ? { metadata: binding.destination.metadata } : {})
    }
  }
}

function assembleGraph(
  root: TransactionRoot,
  origins: readonly TransactionSegment[],
  ids: NearIntentsGraphSegmentIds,
  binding: TransactionProtocolBinding
): TransactionGraph {
  const isRhea = binding.provider === 'rhea-cross-chain-dex'
  const initial = { createdAt: root.createdAt, updatedAt: root.createdAt, revision: 0 }
  return parseTransactionGraph({
    root,
    segments: [
      ...origins,
      {
        id: ids.relay,
        transactionId: root.id,
        role: 'relay',
        target: { kind: 'relay', provider: isRhea ? 'RHEA CrossChainDex' : 'NEAR Intents' },
        status: 'created',
        requiredForFinality: isRhea ? binding.isCrossChain : true,
        dependsOn: origins.map(origin => origin.id),
        evidence: { externalReference: isRhea ? binding.quoteHandle : binding.depositAddress },
        ...initial
      },
      {
        id: ids.destination,
        transactionId: root.id,
        role: 'destination',
        target:
          binding.kind === 'supply'
            ? {
                kind: 'protocol',
                provider: 'RHEA Lending',
                account: binding.destination.recipient
              }
            : { kind: 'onchain', chainId: binding.destination.chainId },
        status: 'created',
        requiredForFinality: true,
        dependsOn: [ids.relay],
        ...initial
      },
      {
        id: ids.refund,
        transactionId: root.id,
        role: 'refund',
        target: { kind: 'onchain', chainId: binding.origin.chainId },
        status: 'created',
        requiredForFinality: false,
        dependsOn: [ids.relay],
        ...initial
      }
    ]
  })
}

function signedGraph(
  input: SignedGraphInput,
  binding: RheaSwapTransactionBinding,
  segmentIds: readonly TransactionSegmentId[],
  origins: readonly TransactionSegment[],
  status: 'broadcast' | 'signed'
): TransactionGraph {
  const root: TransactionRoot = {
    id: input.transactionId,
    scope: input.scope,
    kind: getTransactionProtocolIntentKind(binding),
    status,
    segmentIds,
    createdAt: input.now,
    updatedAt: input.now,
    revision: 0,
    intent: {
      schemaVersion: 1,
      direction: 'outgoing',
      ...rheaAmounts(binding),
      sender: { chainId: binding.origin.chainId, address: binding.sender },
      recipient: {
        chainId: binding.destination.chainId,
        address: binding.destination.recipient
      },
      protocol: binding
    }
  }
  return assembleGraph(root, origins, input.segmentIds, binding)
}

export function createRheaSwapSignedOrderGraph(
  input: SingleOriginInput & { readonly orderId: string }
): TransactionGraph {
  const binding = parseRheaSwapTransactionBinding(input.binding)
  const ids = orderedSegmentIds([input.segmentIds.origin], input.segmentIds)
  if (
    new Set(ids).size !== ids.length ||
    input.orderId.length === 0 ||
    input.orderId.length > 512 ||
    input.orderId.trim() !== input.orderId ||
    !Number.isSafeInteger(input.now) ||
    input.now < 0
  ) {
    throw new Error('Invalid RHEA Swap signed-order graph input')
  }
  const origin: TransactionSegment = {
    id: input.segmentIds.origin,
    transactionId: input.transactionId,
    role: 'origin',
    target: { kind: 'relay', provider: 'RHEA Signed Order' },
    status: 'broadcast',
    requiredForFinality: true,
    dependsOn: [],
    evidence: { externalReference: input.orderId },
    createdAt: input.now,
    updatedAt: input.now,
    revision: 0
  }
  return signedGraph(input, binding, ids, [origin], 'broadcast')
}

function signedSourceOrigin(
  input: SignedGraphInput,
  binding: RheaSwapTransactionBinding,
  id: TransactionSegmentId,
  transactionHash: string,
  progressLabel?: string
): TransactionSegment {
  return {
    id,
    transactionId: input.transactionId,
    role: 'origin',
    target: { kind: 'onchain', chainId: binding.origin.chainId },
    status: 'signed',
    requiredForFinality: true,
    dependsOn: [],
    evidence: {
      transactionHash,
      ...(progressLabel ? { progressLabel } : {}),
      requiredConfirmations: 1
    },
    createdAt: input.now,
    updatedAt: input.now,
    revision: 0
  }
}

export function createRheaSwapSignedSourceGraph(
  input: SingleOriginInput & { readonly sourceHash: string }
): TransactionGraph {
  const binding = parseRheaSwapTransactionBinding(input.binding)
  const ids = orderedSegmentIds([input.segmentIds.origin], input.segmentIds)
  if (new Set(ids).size !== ids.length || !Number.isSafeInteger(input.now) || input.now < 0) {
    throw new Error('Invalid RHEA Swap signed-source graph input')
  }
  const origin = signedSourceOrigin(input, binding, input.segmentIds.origin, input.sourceHash)
  return signedGraph(input, binding, ids, [origin], 'signed')
}

export function createRheaSwapSignedBatchGraph(
  input: SignedGraphInput & {
    readonly sourceHashes: readonly string[]
    readonly sourceLabels?: readonly string[]
    readonly segmentIds: RheaSwapGraphSegmentIds & {
      readonly origins: readonly TransactionSegmentId[]
    }
  }
): TransactionGraph {
  const binding = parseRheaSwapTransactionBinding(input.binding)
  const ids = orderedSegmentIds(input.segmentIds.origins, input.segmentIds)
  if (
    input.segmentIds.origins.length === 0 ||
    input.segmentIds.origins.length > 16 ||
    input.sourceHashes.length !== input.segmentIds.origins.length ||
    (input.sourceLabels !== undefined && input.sourceLabels.length !== input.sourceHashes.length) ||
    new Set(ids).size !== ids.length ||
    !Number.isSafeInteger(input.now) ||
    input.now < 0
  ) {
    throw new Error('Invalid RHEA Swap signed-batch graph input')
  }
  const origins = input.segmentIds.origins.map((id, index) =>
    signedSourceOrigin(input, binding, id, input.sourceHashes[index], input.sourceLabels?.[index])
  )
  return signedGraph(input, binding, ids, origins, 'signed')
}

function bindPreparedGraph(
  graph: TransactionGraph,
  intent: TransactionIntentSnapshot,
  binding: TransactionProtocolBinding,
  ids: NearIntentsGraphSegmentIds
): TransactionGraph {
  const segmentIds = orderedSegmentIds([graph.segments[0].id], ids)
  const isRhea = binding.provider === 'rhea-cross-chain-dex'
  if (new Set(segmentIds).size !== 4) {
    throw new Error(
      isRhea ? 'RHEA Swap segment IDs must be unique' : 'Near Intents segment IDs must be unique'
    )
  }
  const amounts = isRhea
    ? rheaAmounts(binding)
    : {
        counterAmount: {
          assetId: binding.destination.assetId,
          amountRaw: binding.destination.expectedAmountRaw
        }
      }
  const root = {
    ...graph.root,
    kind: getTransactionProtocolIntentKind(binding),
    segmentIds,
    intent: { ...intent, ...amounts, protocol: binding }
  }
  return assembleGraph(root, graph.segments, ids, binding)
}

export function bindNearIntentsTransactionGraph(input: {
  readonly graph: TransactionGraph
  readonly binding: NearIntentsTransactionBinding
  readonly segmentIds: NearIntentsGraphSegmentIds
  readonly now: number
}): TransactionGraph {
  const graph = parseTransactionGraph(input.graph)
  if (
    graph.root.kind !== 'transfer' ||
    graph.segments.length !== 1 ||
    graph.root.segmentIds.length !== 1 ||
    !graph.root.intent?.primaryAmount ||
    !graph.root.intent.sender ||
    !graph.root.intent.recipient
  ) {
    throw new Error('Near Intents binding requires a prepared single-chain transfer')
  }
  const origin = graph.segments[0]
  if (
    origin.role !== 'origin' ||
    origin.target.kind !== 'onchain' ||
    origin.target.chainId !== graph.root.intent.sender.chainId ||
    graph.root.intent.recipient.chainId !== origin.target.chainId
  ) {
    throw new Error('Near Intents origin segment does not match its transfer snapshot')
  }
  const binding = assertNearIntentsTransferBinding({
    binding: input.binding,
    chainId: origin.target.chainId,
    assetId: graph.root.intent.primaryAmount.assetId,
    recipient: graph.root.intent.recipient.address,
    amountRaw: graph.root.intent.primaryAmount.amountRaw,
    now: input.now
  })
  return bindPreparedGraph(graph, graph.root.intent, binding, input.segmentIds)
}

export function bindRheaSwapTransactionGraph(input: {
  readonly graph: TransactionGraph
  readonly binding: RheaSwapTransactionBinding
  readonly segmentIds: RheaSwapGraphSegmentIds
  readonly now: number
}): TransactionGraph {
  const graph = parseTransactionGraph(input.graph)
  const binding = parseRheaSwapTransactionBinding(input.binding)
  const isTransfer = graph.root.kind === 'transfer'
  const isContractCall = graph.root.kind === 'contract-call'
  const intent = graph.root.intent
  if (
    (!isTransfer && !isContractCall) ||
    graph.segments.length !== 1 ||
    graph.root.segmentIds.length !== 1 ||
    !intent?.sender ||
    !intent.recipient
  ) {
    throw new Error('RHEA Swap binding requires a fresh prepared source transaction')
  }
  const primaryAmount = intent.primaryAmount
  const origin = graph.segments[0]
  if (
    origin.role !== 'origin' ||
    origin.target.kind !== 'onchain' ||
    origin.target.chainId !== binding.origin.chainId ||
    (isTransfer &&
      (!primaryAmount ||
        primaryAmount.assetId !== binding.origin.assetId ||
        primaryAmount.amountRaw !== binding.originAmountRaw)) ||
    intent.sender.address !== binding.sender ||
    intent.recipient.address !== binding.sourceTarget
  ) {
    throw new Error('RHEA Swap binding does not match the source transfer')
  }
  if (binding.expiresAt <= input.now) {
    throw new Error('RHEA Swap quote expired. Get a new quote and review it again.')
  }
  return bindPreparedGraph(graph, intent, binding, input.segmentIds)
}
