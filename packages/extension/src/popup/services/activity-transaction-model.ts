import { getActivityAssetEffects, type ActivityItem } from '@/core/activity'
import { displayedTransactionNetworkFee } from '@/core/transactions/domain/transaction'
import { english, type Translator } from '@/i18n/translator'
import { resolveActivityChainId } from '@/core/activity/activity-chain'
import type { ConfidentialFundingPlan } from '@/core/services/confidential-funding'
import { formatBaseUnitAmount } from '@/lib/number-format'
import type { Network } from '@/types'
import {
  getActivityAction,
  isActivityShieldSend,
  type ActivityPerspective
} from './activity-action-label'
import {
  getActivityApprovalDetails,
  getActivityInteractionPresentation
} from './activity-interaction-adapters'
import type { ActivityAssetMetadata, ActivityChainMetadata } from './activity-presentation-catalog'
import {
  getActivityTransactionReferences,
  isActivityTransactionHash
} from './activity-transaction-references'
import {
  getActivityDisplayChanges,
  getActivityProgressSteps,
  getActivityStatusPresentation,
  getActivitySwapPresentation,
  getActivityTransferRecipient,
  getClusterBatchStatusLabel,
  getClusterSettledDestination,
  getDirectSwapOrigin,
  isDirectAccountMove,
  resolveActivityChainMetadata
} from './multichain-activity-presentation'
import type { ActivityExecutionAddressModes } from './activity-balance-route'
import { getShieldFundsNotice } from './shield-transfer'

type ActivitySwap = NonNullable<ReturnType<typeof getActivitySwapPresentation>>
type ActivityStatus = ReturnType<typeof getActivityStatusPresentation>

export interface SwapReviewDetails {
  readonly senderAddress?: string
  readonly recipient?: string
  readonly privateRecipient?: boolean
  readonly fee?: { readonly value: string; readonly symbol: string; readonly label?: string }
}

export interface ActivityTransactionFallback extends SwapReviewDetails {
  readonly source?: { readonly value: string; readonly symbol: string }
  readonly destination?: { readonly value: string; readonly symbol: string }
  readonly sourceNetwork?: string
  readonly destinationNetwork?: string
  readonly toLabel?: string
}

export interface ActivityTransactionView {
  readonly item: ActivityItem
  readonly shieldFundsNotice: string | null
  readonly network: Network
  readonly swap: ActivitySwap | null
  readonly status: ActivityStatus
  readonly statusLabel: string
  readonly statusTone: ActivityStatus['tone']
  readonly clusterPlan: ConfidentialFundingPlan | null
  readonly amount: {
    readonly value: string
    readonly symbol: string
    readonly prefix: string
  } | null
  readonly changes: ReturnType<typeof getActivityDisplayChanges>
  readonly showChanges: boolean
  readonly primaryChainId: string | undefined
  readonly primaryNetworkName: string
  readonly primaryChainIconAlias: string | undefined
  readonly interaction: ReturnType<typeof getActivityInteractionPresentation>
  readonly displayMetadata: ActivityAssetMetadata['metadata'] | undefined
  readonly recipient: string | undefined
  readonly recipientLabel: string
  readonly approvalTokenSymbol: string | undefined
  readonly senderAddress: string | undefined
  readonly senderChainId: string | undefined
  readonly fromLabel: string | undefined
  readonly toLabel: string | undefined
  readonly fee: { readonly value: string; readonly symbol: string; readonly label: string } | null
  readonly references: ReturnType<typeof getActivityTransactionReferences>
  readonly confidentialReference: { readonly label: string; readonly value: string } | null
  readonly replacementReferences: readonly {
    readonly id: string
    readonly hash: string
    readonly chainId: string | null
  }[]
  readonly progressSteps: ReturnType<typeof getActivityProgressSteps>
  readonly isCrossChain: boolean
  readonly isIncoming: boolean
  readonly isShieldMove: boolean
  readonly isShieldSend: boolean
  readonly isMove: boolean
  readonly isRefunded: boolean
  readonly actionSide: 'source' | 'destination' | 'none'
}

export function buildActivityTransactionView(
  input: {
    readonly item: ActivityItem
    readonly network: Network
    readonly assetMetadata: ReadonlyMap<string, ActivityAssetMetadata>
    readonly chainMetadata: ReadonlyMap<string, ActivityChainMetadata>
    readonly executionAddressModes?: ActivityExecutionAddressModes
    readonly perspective?: ActivityPerspective
    readonly fallback?: ActivityTransactionFallback
    readonly refunded?: boolean
    readonly replacementHash?: string
    readonly statusLabel?: string
    readonly statusTone?: ActivityStatus['tone']
    readonly confidentialPlan?: ConfidentialFundingPlan | null
  },
  t: Translator = english
): ActivityTransactionView {
  const { item, network, assetMetadata, chainMetadata, fallback } = input
  const plan = input.confidentialPlan
  const confidentialPlan =
    plan?.transactionId === item.id &&
    plan.network === network &&
    plan.keyDomainId === item.scope.keyDomainId &&
    plan.accountId === item.scope.accountId
      ? plan
      : null
  const clusterPlan = confidentialPlan?.operation === 'cluster' ? confidentialPlan : null
  const rawSwap = getActivitySwapPresentation(
    item,
    assetMetadata,
    chainMetadata,
    input.executionAddressModes,
    getClusterSettledDestination(item, clusterPlan)
  )
  const sourceAmount = item.snapshot?.primaryAmount
  const destinationAmount = item.snapshot?.counterAmount
  const swap = rawSwap
    ? {
        ...rawSwap,
        ...(rawSwap.source || !fallback?.source || !sourceAmount
          ? {}
          : {
              source: {
                assetId: sourceAmount.assetId,
                symbol: fallback.source.symbol,
                exact: fallback.source.value,
                formatted: fallback.source.value
              }
            }),
        ...(rawSwap.destination || !fallback?.destination || !destinationAmount
          ? {}
          : {
              destination: {
                assetId: destinationAmount.assetId,
                symbol: fallback.destination.symbol,
                exact: fallback.destination.value,
                formatted: fallback.destination.value
              }
            }),
        sourceNetwork:
          rawSwap.sourceNetwork === 'Unknown network'
            ? (fallback?.sourceNetwork ?? rawSwap.sourceNetwork)
            : rawSwap.sourceNetwork,
        destinationNetwork:
          rawSwap.destinationNetwork === 'Unknown network'
            ? (fallback?.destinationNetwork ?? rawSwap.destinationNetwork)
            : rawSwap.destinationNetwork
      }
    : null
  const action = getActivityAction(
    item,
    input.perspective,
    swap ?? {
      sourceAccountMode: item.snapshot?.sender?.address
        ? input.executionAddressModes?.get(item.snapshot.sender.address.toLowerCase())
        : undefined,
      destinationAccountMode: item.snapshot?.recipient?.address
        ? input.executionAddressModes?.get(item.snapshot.recipient.address.toLowerCase())
        : undefined
    }
  )
  const asset = sourceAmount ? assetMetadata.get(sourceAmount.assetId) : undefined
  const displayMetadata = asset?.metadata ?? sourceAmount?.metadata
  const amount =
    sourceAmount && displayMetadata
      ? {
          value: formatBaseUnitAmount(sourceAmount.amountRaw, displayMetadata.decimals),
          symbol: displayMetadata.symbol,
          prefix:
            action.side === 'destination' ||
            item.failureCode === 'refunded' ||
            item.kind === 'receive' ||
            item.snapshot?.direction === 'incoming'
              ? '+'
              : action.side === 'source' || item.snapshot?.direction === 'outgoing'
                ? '−'
                : ''
        }
      : fallback?.source
        ? {
            value: fallback.source.value,
            symbol: fallback.source.symbol,
            prefix:
              action.side === 'destination' || item.snapshot?.direction === 'incoming' ? '+' : '−'
          }
        : null
  const changes = getActivityDisplayChanges(item, assetMetadata)
    .filter(change => !change.isRaw)
    .sort((left, right) =>
      left.direction === right.direction || action.side === 'none'
        ? 0
        : left.direction === (action.side === 'destination' ? 'incoming' : 'outgoing')
          ? -1
          : 1
    )
    .slice(0, 2)
  const showChanges =
    getActivityAssetEffects(item) !== undefined &&
    !(item.kind === 'transfer' && item.snapshot?.direction === 'self')
  const primaryChainId = asset?.asset.chainId ?? resolveActivityChainId(item)
  const interaction = getActivityInteractionPresentation(item, primaryChainId)
  const chain = primaryChainId
    ? resolveActivityChainMetadata(primaryChainId, chainMetadata)
    : undefined
  const status = getActivityStatusPresentation(item, t)
  const direction = item.snapshot?.direction
  const isShieldMove = Boolean(
    item.snapshot?.shield && direction === 'self' && item.snapshot.shield.operation !== 'swap'
  )
  const isMove = isShieldMove || (swap !== null && isDirectAccountMove(item, swap))
  const isShieldSend =
    isActivityShieldSend(item) ||
    (item.snapshot?.shield?.operation === 'confidential-transfer' && direction === 'outgoing')
  const references = getActivityTransactionReferences(item)
  const confidentialIntentHash = confidentialPlan?.withdraws
    .find(row => row.intentHash?.trim())
    ?.intentHash?.trim()
  const confidentialReference =
    confidentialPlan?.operation === 'swap' &&
    confidentialPlan.sourceDomain === 'shield' &&
    confidentialPlan.destinationDomain === 'shield'
      ? confidentialIntentHash
        ? { label: 'Intent Hash', value: confidentialIntentHash }
        : confidentialPlan.orderId?.trim()
          ? { label: 'Order ID', value: confidentialPlan.orderId.trim() }
          : null
      : null
  const replacementReferences = item.segments.flatMap(segment => {
    const hash = segment.evidence?.replacementTransactionHash
    const chainId = segment.target.kind === 'onchain' ? segment.target.chainId : null
    return hash && isActivityTransactionHash(hash, chainId)
      ? [{ id: segment.id, hash, chainId }]
      : []
  })
  const origin = item.segments.find(
    segment => segment.role === 'origin' && segment.target.kind === 'onchain'
  )
  const replacementChainId = origin?.target.kind === 'onchain' ? origin.target.chainId : null
  if (
    input.replacementHash &&
    origin &&
    replacementChainId &&
    isActivityTransactionHash(input.replacementHash, replacementChainId) &&
    !replacementReferences.some(reference => reference.hash === input.replacementHash)
  ) {
    replacementReferences.push({
      id: origin.id,
      hash: input.replacementHash,
      chainId: replacementChainId
    })
  }
  let fee: ActivityTransactionView['fee'] = null
  const displayedFee = displayedTransactionNetworkFee(item.snapshot)
  const feeMetadata = displayedFee
    ? (assetMetadata.get(displayedFee.assetId)?.metadata ?? displayedFee.metadata)
    : undefined
  if (displayedFee && feeMetadata) {
    fee = {
      value: formatBaseUnitAmount(displayedFee.amountRaw, feeMetadata.decimals),
      symbol: feeMetadata.symbol,
      label: t(
        item.snapshot?.evm && !item.snapshot.networkFee ? 'send.maxNetworkFee' : 'send.networkFee'
      )
    }
  } else if (fallback?.fee) {
    fee = { ...fallback.fee, label: fallback.fee.label ?? t('send.networkFee') }
  }
  const sender = item.snapshot?.sender
  const recipient = swap?.recipientAddress ?? getActivityTransferRecipient(item)
  const approval = getActivityApprovalDetails(item, assetMetadata)
  return {
    item,
    network,
    swap,
    status,
    statusLabel:
      input.statusLabel ?? (clusterPlan ? getClusterBatchStatusLabel(clusterPlan) : status.label),
    statusTone: input.statusTone ?? status.tone,
    clusterPlan,
    amount,
    changes,
    showChanges,
    primaryChainId,
    primaryNetworkName:
      chain?.displayName ?? interaction?.fallbackNetworkName ?? fallback?.sourceNetwork ?? 'Wallet',
    primaryChainIconAlias: chain?.iconAlias ?? interaction?.fallbackChainIconAlias,
    interaction,
    displayMetadata,
    recipient,
    recipientLabel: interaction?.targetLabel ?? 'To',
    approvalTokenSymbol: approval?.tokenSymbol,
    senderAddress: sender?.address,
    senderChainId: sender?.chainId,
    fromLabel:
      item.snapshot?.shield?.sourceDomain === 'shield'
        ? 'NEAR Confidential'
        : item.source === 'zcash-v1' &&
            item.kind === 'transfer' &&
            direction === 'outgoing' &&
            !sender
          ? 'Shielded Pool'
          : undefined,
    toLabel:
      item.snapshot?.shield?.destinationDomain === 'shield' ||
      swap?.destinationNetwork === 'NEAR Confidential'
        ? 'NEAR Confidential'
        : undefined,
    fee,
    references,
    confidentialReference,
    replacementReferences,
    progressSteps: getActivityProgressSteps(item, chainId =>
      chainId === 'near:mainnet'
        ? 'NEAR'
        : (resolveActivityChainMetadata(chainId, chainMetadata)?.displayName ?? 'Unknown network')
    ),
    isCrossChain: item.segments.length > 1 && !getDirectSwapOrigin(item),
    isIncoming:
      action.side === 'destination' ||
      (action.side === 'none' && (item.kind === 'receive' || direction === 'incoming')),
    isShieldMove,
    isShieldSend,
    isMove,
    isRefunded: input.refunded === true || item.failureCode === 'refunded',
    shieldFundsNotice: getShieldFundsNotice(confidentialPlan, item, t),
    actionSide: action.side
  }
}
