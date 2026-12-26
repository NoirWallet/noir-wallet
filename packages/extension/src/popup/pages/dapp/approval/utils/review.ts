import {
  parseBitcoinSigningSummary,
  parseEvmAddNetworkApproval,
  parseEvmMessageSummary,
  parseEvmPrivateTransferApproval,
  parseEvmTransactionSummary,
  parseNativeSigningSummary
} from '@/popup/services/dapp-approval-summary'
import type { ApprovalActionFlags } from './actions'

export function parseApprovalReview(data: any, flags: ApprovalActionFlags) {
  const evmAddNetwork =
    flags.isEvmNetwork && data.action === 'add' ? parseEvmAddNetworkApproval(data) : null
  const evmTransactionSummary = flags.isEvmTransaction
    ? parseEvmTransactionSummary(data.review?.summary)
    : null
  const evmPrivateTransfer = flags.isEvmPrivateTransfer
    ? parseEvmPrivateTransferApproval(data)
    : null
  const evmMessageSummary = flags.isEvmMessage ? parseEvmMessageSummary(data.review?.summary) : null
  const evmExecutionMode =
    data.executionMode === 'private' || data.executionMode === 'main'
      ? data.executionMode
      : undefined
  const bitcoinSigningSummary = flags.isBitcoinTransaction
    ? parseBitcoinSigningSummary(data.review?.summary, 'transaction')
    : flags.isBitcoinMessage
      ? parseBitcoinSigningSummary(data.review?.summary, 'message')
      : null
  const nativeSigningSummary =
    flags.isSolanaTransaction || flags.isSolanaMessage
      ? parseNativeSigningSummary(
          data.review?.summary,
          'solana',
          flags.isSolanaMessage ? 'message' : 'transaction'
        )
      : flags.isNearTransaction || flags.isNearMessage || flags.isNearDelegateAction
        ? parseNativeSigningSummary(
            data.review?.summary,
            'near',
            flags.isNearMessage ? 'message' : 'transaction'
          )
        : null

  return {
    evmAddNetwork,
    evmTransactionSummary,
    evmPrivateTransfer,
    evmMessageSummary,
    evmExecutionMode,
    bitcoinSigningSummary,
    nativeSigningSummary
  }
}

export function approvalPalette(input: {
  readonly evmExecutionMode: 'private' | 'main' | undefined
  readonly executionMode: unknown
  readonly isEvmPrivateTransfer: boolean
  readonly isEvmGasFunding: boolean
}): 'incognito' | 'public' {
  return input.evmExecutionMode === 'private' ||
    input.executionMode === 'private' ||
    input.isEvmPrivateTransfer ||
    input.isEvmGasFunding
    ? 'incognito'
    : 'public'
}
