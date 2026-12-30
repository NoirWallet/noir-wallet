import type { ActivityItem } from '@/core/activity'
import { decodeErc20CalldataRequest } from '@/infrastructure/chains/evm/evm-contract-call-classification'
import {
  formatSpendingCap,
  unlimitedSpendingCapRaw
} from '@/infrastructure/chains/evm/erc20-approve-amount'
import { formatSortAddress } from '@/lib/format'
import type { ActivityAssetMetadata } from '@/popup/services/activity-presentation-catalog'

export interface ActivityApprovalPresentation {
  readonly tokenAddress?: string
  readonly tokenSymbol?: string
  readonly decimals?: number
  readonly spender?: string
  readonly amountRaw?: string
  readonly unlimited: boolean
  readonly formattedAmount?: string
}

function catalogToken(
  item: ActivityItem,
  assets: ReadonlyMap<string, ActivityAssetMetadata>
): ActivityAssetMetadata | undefined {
  const recipient = item.snapshot?.recipient
  if (!recipient?.chainId.startsWith('eip155:') || !/^0x[0-9a-fA-F]{40}$/.test(recipient.address)) {
    return undefined
  }
  return [...assets.values()].find(
    entry =>
      entry.asset.kind === 'token' &&
      entry.asset.chainId === recipient.chainId &&
      entry.asset.namespace === 'erc20' &&
      entry.asset.reference.toLowerCase() === recipient.address.toLowerCase()
  )
}

function decodedApproval(
  item: ActivityItem
): Readonly<{ spender: string; amountRaw: string }> | undefined {
  const stored = item.snapshot?.evmApproval
  if (stored) return { spender: stored.spender, amountRaw: stored.amountRaw }
  const decoded = decodeErc20CalldataRequest(item.snapshot?.evm?.unsignedTransaction?.input)
  if (!decoded || decoded.kind !== 'approve') return undefined
  return { spender: decoded.spender, amountRaw: decoded.amountRaw }
}

export function getActivityApprovalPresentation(
  item: ActivityItem,
  assets: ReadonlyMap<string, ActivityAssetMetadata>
): ActivityApprovalPresentation | null {
  if (item.kind !== 'approve') return null
  const recipient = item.snapshot?.recipient
  const tokenAddress =
    recipient?.chainId.startsWith('eip155:') && /^0x[0-9a-fA-F]{40}$/.test(recipient.address)
      ? recipient.address
      : undefined
  const token = catalogToken(item, assets)
  const decoded = decodedApproval(item)
  const decimals = token?.metadata.decimals
  const tokenSymbol =
    token?.metadata.symbol ?? (tokenAddress ? formatSortAddress(tokenAddress) : undefined)
  const unlimited = decoded?.amountRaw === unlimitedSpendingCapRaw()
  const formattedAmount =
    decoded === undefined
      ? undefined
      : unlimited || decimals !== undefined
        ? formatSpendingCap(decoded.amountRaw, decimals ?? 0)
        : decoded.amountRaw
  return Object.freeze({
    ...(tokenAddress === undefined ? {} : { tokenAddress }),
    ...(tokenSymbol === undefined ? {} : { tokenSymbol }),
    ...(decimals === undefined ? {} : { decimals }),
    ...(decoded === undefined ? {} : { spender: decoded.spender, amountRaw: decoded.amountRaw }),
    unlimited,
    ...(formattedAmount === undefined ? {} : { formattedAmount })
  })
}
