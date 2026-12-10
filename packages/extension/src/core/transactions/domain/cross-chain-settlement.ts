import { INTENTS_ASSET_IDS } from '@/config/intents-asset-ids'
import type { QuoteBinding, Transaction, TransactionStatus, TransactionType } from '@/types'
import type { TransactionLifecycleStatus, TransactionSegment } from './transaction'
import { ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { getRequiredConfirmations } from '@/lib/transaction-status'

interface CrossChainRoute {
  destinationAsset?: string
  destinationChain?: string
  recipientType?: QuoteBinding['recipientType']
}

/**
 * Resolves the local activity status after the cross-chain relay finishes.
 */
export function getCrossChainCompletionStatus(
  type: TransactionType,
  route?: CrossChainRoute
): TransactionStatus {
  return type === 'withdraw' || type === 'claim' || (type === 'swap' && isZcashDestination(route))
    ? 'relay_confirmed'
    : 'success'
}

export function isZcashDestination(route?: CrossChainRoute): boolean {
  if (route?.recipientType === 'CONFIDENTIAL_INTENTS') return false
  if (route?.destinationAsset === INTENTS_ASSET_IDS.zec) return true

  const destinationChain = route?.destinationChain?.trim().toLowerCase()
  return (
    route?.destinationAsset === `${ZCASH_CHAIN_IDS.mainnet}/slip44:133` ||
    route?.destinationAsset === `${ZCASH_CHAIN_IDS.testnet}/slip44:133` ||
    destinationChain === 'zec' ||
    destinationChain === 'zcash' ||
    destinationChain === ZCASH_CHAIN_IDS.mainnet ||
    destinationChain === ZCASH_CHAIN_IDS.testnet
  )
}

export function parseIndependentZcashDestinationHash(
  hash: string | null | undefined,
  originHashes: readonly string[] = []
): string | null {
  const normalize = (value: string) => value.toLowerCase().replace(/^0x/, '')
  if (!hash) return null
  const txid = normalize(hash)
  return /^[0-9a-f]{64}$/.test(txid) && !originHashes.some(origin => normalize(origin) === txid)
    ? txid
    : null
}

export function observeZcashDestinationDepth(minedConfirmations: number | null) {
  const requiredConfirmations = getRequiredConfirmations('receive')
  const status =
    minedConfirmations === null
      ? 'broadcast'
      : minedConfirmations >= requiredConfirmations
        ? 'final'
        : 'confirming'
  return Object.freeze({ status, confirmations: minedConfirmations ?? 0, requiredConfirmations })
}

export function getDestinationSettlementMode(target: TransactionSegment['target']) {
  if (target.kind === 'protocol') return 'protocol'
  if (
    target.kind === 'onchain' &&
    (target.chainId === ZCASH_CHAIN_IDS.mainnet || target.chainId === ZCASH_CHAIN_IDS.testnet)
  )
    return 'zcash-confirmations'
  return 'destination-hash'
}

/**
 * Transactions whose final status is owned by the Intents status API rather
 * than confirmation of their origin-chain Zcash transaction.
 */
export function isIntentsSettledTransaction(
  type: TransactionType | undefined
): type is 'supply' | 'swap' {
  return type === 'supply' || type === 'swap'
}

export function getZcashIntentsOriginStatus(
  transaction: Pick<Transaction, 'txHash' | 'status' | 'confirmations'>
): TransactionLifecycleStatus {
  if (!transaction.txHash) return transaction.status === 'failed' ? 'failed' : 'created'
  if (transaction.status === 'success' || transaction.status === 'relay_confirmed') return 'final'
  if (transaction.confirmations != null && transaction.confirmations > 0) return 'final'
  return 'broadcast'
}

/**
 * Returns whether an interrupted withdraw/claim still needs the Intents relay
 * monitor before a destination Zcash transaction hash is available.
 */
export function needsRelayStatusRecovery(
  transaction: Pick<Transaction, 'type' | 'status' | 'depositAddress' | 'destinationTxHash'> &
    Partial<Pick<Transaction, 'quoteBinding'>>
): boolean {
  if (
    (transaction.type !== 'withdraw' &&
      transaction.type !== 'claim' &&
      !(
        transaction.type === 'swap' &&
        transaction.quoteBinding?.provider === 'near-intents' &&
        transaction.quoteBinding.quoteHandle
      )) ||
    !transaction.depositAddress ||
    transaction.destinationTxHash
  ) {
    return false
  }

  return transaction.status === 'pending' || transaction.status === 'relay_confirmed'
}
