import type {
  ConfidentialFundingPhase,
  ConfidentialFundingProgress
} from '@/core/services/confidential-funding'
import type { SwapStatus } from '@/core/services/intents-api'
import { isRheaIntentsRoute } from '@/core/transactions/domain'
import { isZcashDestination } from '@/lib/cross-chain-transaction'
import type { TransactionResultCopy, TransactionResultStatus } from '@/lib/transaction-status-copy'
import {
  getKnownEvmNetworkIdentities,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import {
  getBitcoinChainId,
  getZcashChainId,
  parseAssetId,
  parseChainId
} from '@/core/chains/registry'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import { formatExplorerUrl, getChainFromAssetId } from '@/lib/format'
import type { Network } from '@/types'
import { isInternalSwapProvider } from './rhea-swap-client'
import type { TransactionProgressStep } from './transaction-progress'

export type ConfidentialFundingStatusView = ConfidentialFundingProgress &
  Readonly<{ phase: ConfidentialFundingPhase }>

export function waitsForSwapZcashDestination(
  status: SwapStatus | null | undefined,
  destinationChain: string | undefined,
  internalDestination: boolean,
  providerSettlesDestination: boolean
): boolean {
  return (
    !internalDestination &&
    !providerSettlesDestination &&
    status?.status === 'SUCCESS' &&
    isZcashDestination({ destinationAsset: status.destinationAsset, destinationChain })
  )
}

export function getSwapResultStatus(
  beforeSubmission: 'submitting' | 'approval-failed' | 'retry' | 'review-required' | undefined,
  copy: Pick<TransactionResultCopy, 'title' | 'resultStatus'>,
  originTxHash?: string
) {
  switch (beforeSubmission) {
    case 'approval-failed':
      return { result: 'failed', label: 'Failed', tone: 'error' } as const
    case 'submitting':
      return { result: 'loading', label: 'Submitting', tone: 'neutral' } as const
    case 'retry':
      return { result: copy.resultStatus, label: 'Quote unavailable', tone: 'warning' } as const
    case 'review-required':
      return { result: copy.resultStatus, label: 'Review required', tone: 'warning' } as const
  }
  const result = copy.resultStatus
  switch (result) {
    case 'success':
      return { result, label: 'Completed', tone: 'success' } as const
    case 'failed':
      return { result, label: copy.title, tone: 'error' } as const
    case 'warning':
      return { result, label: copy.title, tone: 'warning' } as const
    default:
      return { result, label: originTxHash ? 'Submitted' : 'Pending', tone: 'neutral' } as const
  }
}

export function directSwapResultIsComplete({
  direct,
  activityStatus,
  intentsStatus
}: {
  readonly direct: boolean
  readonly activityStatus?: string | null
  readonly intentsStatus?: string | null
}): boolean {
  return (
    direct &&
    activityStatus === 'final' &&
    (intentsStatus == null ||
      intentsStatus === 'PENDING_DEPOSIT' ||
      intentsStatus === 'KNOWN_DEPOSIT_TX')
  )
}

export function isDirectSameChainSwapResult({
  sourceNetwork,
  destinationNetwork,
  signedOrder,
  internalDestination,
  hasSeparateSettlement
}: {
  readonly sourceNetwork?: string
  readonly destinationNetwork?: string
  readonly signedOrder?: boolean
  readonly internalDestination: boolean
  readonly hasSeparateSettlement: boolean
}): boolean {
  return (
    !!sourceNetwork &&
    sourceNetwork === destinationNetwork &&
    !signedOrder &&
    !internalDestination &&
    !hasSeparateSettlement
  )
}

export function getSwapResultProgressSteps({
  steps,
  sourceNetwork,
  destinationNetwork,
  router,
  signedOrder,
  internalDestination,
  hasSeparateSettlement,
  submittingOrigin
}: {
  readonly steps: readonly TransactionProgressStep[]
  readonly sourceNetwork?: string
  readonly destinationNetwork?: string
  readonly router?: string
  readonly signedOrder?: boolean
  readonly internalDestination: boolean
  readonly hasSeparateSettlement: boolean
  readonly submittingOrigin: boolean
}): readonly TransactionProgressStep[] {
  const intents = !!router && isRheaIntentsRoute(router)
  const direct = isDirectSameChainSwapResult({
    sourceNetwork,
    destinationNetwork,
    signedOrder,
    internalDestination,
    hasSeparateSettlement
  })
  return steps
    .filter(step => !direct || step.id === 'origin')
    .map(step => {
      switch (step.id) {
        case 'origin':
          return {
            ...step,
            label: signedOrder && !submittingOrigin ? 'Order submitted' : 'Origin transaction',
            detail: signedOrder ? step.detail : (step.detail ?? sourceNetwork),
            ...(submittingOrigin ? { state: 'active', statusLabel: 'Submitting' } : {})
          }
        case 'intents':
          return {
            ...step,
            label:
              router && isInternalSwapProvider(router)
                ? 'Crosschain'
                : intents
                  ? 'Intents processing'
                  : 'Cross-chain'
          }
        case 'destination':
          return step.label === 'Destination transfer'
            ? { ...step, label: 'Destination transaction', detail: destinationNetwork }
            : step
        default:
          return step
      }
    })
}

function getNativeExplorerChainId(alias: string, network: Network): string | undefined {
  switch (alias) {
    case 'zec':
    case 'zcash':
      return getZcashChainId(network)
    case 'btc':
    case 'bitcoin':
      return getBitcoinChainId(network)
    case 'sol':
    case 'solana':
      return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
    case 'near':
      return getNearNetworkConfig(network).chainId
  }
}

function getSwapTransactionExplorerUrl(
  assetId: string | undefined,
  fallbackChain: string | undefined,
  hash: string,
  network: Network
): string {
  let chainId: string | undefined
  if (assetId) {
    try {
      chainId = parseAssetId(assetId).chainId
    } catch {
      try {
        chainId = parseChainId(assetId).id
      } catch {
        // Legacy Intents assets use protocol-specific identifiers.
      }
    }
  }
  const inferredChain = getChainFromAssetId(assetId ?? '').toLowerCase()
  const normalizedHint = fallbackChain?.trim().toLowerCase()
  const legacyChain =
    assetId?.startsWith('nep141:') && inferredChain === 'near' && normalizedHint
      ? normalizedHint
      : inferredChain || normalizedHint || ''
  const rheaHint =
    network === 'mainnet' && chainId?.startsWith('rhea:') ? normalizedHint : undefined
  const configuredChain = getKnownEvmNetworkIdentities(network).find(chain =>
    chainId && !rheaHint ? chain.chainId === chainId : chain.iconChain === (rheaHint ?? legacyChain)
  )
  const nativeChainId =
    !chainId || rheaHint ? getNativeExplorerChainId(rheaHint ?? legacyChain, network) : undefined
  const resolvedChainId = configuredChain?.chainId ?? nativeChainId ?? chainId
  const chainUrl = resolvedChainId
    ? formatChainTransactionExplorerUrl(resolvedChainId, hash, network)
    : ''
  const legacyUrl =
    !resolvedChainId && network === 'mainnet' ? formatExplorerUrl(legacyChain, hash) : ''
  return chainUrl || legacyUrl
}

export function getSwapTransactionReferences({
  status,
  originTxHash,
  originChain,
  destinationChain,
  network
}: {
  readonly status: SwapStatus | null
  readonly originTxHash?: string
  readonly originChain?: string
  readonly destinationChain?: string
  readonly network: Network
}) {
  const details = status?.swapDetails
  const origin = [
    ...(originTxHash ? [{ hash: originTxHash }] : []),
    ...(details?.originChainTxHashes ?? [])
  ]
  const groups = [
    { role: 'origin', hashes: origin, asset: status?.originAsset, chain: originChain },
    {
      role: 'refund',
      hashes: details?.refundChainTxHashes,
      asset: status?.originAsset,
      chain: originChain
    },
    {
      role: 'destination',
      hashes: details?.destinationChainTxHashes,
      asset: status?.destinationAsset,
      chain: destinationChain
    }
  ] as const
  const seen = new Set<string>()
  return groups.flatMap(({ role, hashes, asset, chain }) =>
    (hashes ?? []).flatMap(({ hash }) => {
      const url = getSwapTransactionExplorerUrl(asset, chain, hash, network)
      const key = url || `${role}:${hash}`
      if (seen.has(key)) return []
      seen.add(key)
      return [{ role, hash, url }]
    })
  )
}

export function getSwapResultAction(
  status: TransactionResultStatus,
  needsAuthorization: boolean,
  hasConfidentialFunding = false
): 'continue' | 'view-activity' | 'done' {
  if (needsAuthorization) return 'continue'
  return status === 'success' || (status === 'failed' && hasConfidentialFunding)
    ? 'done'
    : 'view-activity'
}

export function getSwapActionLabels(actionName?: string): {
  sendLabel: string
  receiveLabel: string
} {
  switch (actionName) {
    case 'Supply':
      return { sendLabel: 'Send', receiveLabel: 'Supplied' }
    case 'Withdraw':
      return { sendLabel: 'Withdraw', receiveLabel: 'Received' }
    case 'Claim':
      return { sendLabel: 'Claimed', receiveLabel: 'Received' }
    default:
      return { sendLabel: 'Send', receiveLabel: 'Receive' }
  }
}

export function getConfidentialFundingStatusCopy(
  funding: ConfidentialFundingStatusView,
  actionLabel: string
): TransactionResultCopy {
  return {
    title: funding.stage === 'ready' ? `${actionLabel} Ready` : funding.message,
    description:
      funding.phase === 'needs-auth'
        ? 'Confidential funding is paused until authorization is renewed.'
        : funding.stage === 'processing'
          ? `${funding.completed} of ${funding.total} transfers completed.`
          : funding.stage === 'ready'
            ? 'Confidential funds are ready.'
            : funding.phase === 'partial'
              ? 'Some transfers completed.'
              : funding.phase === 'refunded'
                ? 'The transfer was refunded.'
                : funding.stage === 'failed'
                  ? 'Confidential funding could not be completed.'
                  : 'Preparing your transfer.',
    resultStatus:
      funding.stage === 'ready'
        ? 'success'
        : funding.stage === 'failed'
          ? funding.phase === 'partial' || funding.phase === 'refunded'
            ? 'warning'
            : 'failed'
          : 'loading'
  }
}
