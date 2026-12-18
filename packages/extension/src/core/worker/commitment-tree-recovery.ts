import { ZcashSyncRequiredError } from '../zcash/transfer-result'

function isIncompleteCommitmentTreeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('CommitmentTree(Query(TreeIncomplete')
}

const MAX_TRANSFER_CATCH_UP_BLOCKS = 500

function isTransparentHistoryIncomplete(error: unknown): boolean {
  return error instanceof Error && error.name === 'TransparentHistoryIncomplete'
}

function isScanSensitiveProposalError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    error.name === 'BonsaiActivationUnknown' ||
    /^Failed to propose transfer\.[\s\S]*\bInsufficientFunds\s*\{/.test(error.message) ||
    error.message === 'Wallet must be synced to an ordinary anchor for custom expiry'
  )
}

export async function runWithCommitmentTreeRecovery<T>({
  refresh,
  recover,
  pendingScanBlocks,
  operation,
  recoverTransparentHistory
}: {
  refresh: () => Promise<void>
  recover: (minimumBlocks?: number) => Promise<void>
  pendingScanBlocks: () => Promise<number>
  operation: () => Promise<T>
  recoverTransparentHistory?: () => Promise<void>
}): Promise<T> {
  await refresh()

  let scanned = false
  let historyRead = false
  for (;;) {
    try {
      return await operation()
    } catch (error) {
      if (error instanceof Error && error.name === 'TransactionSubmissionUnknown') throw error
      if (isTransparentHistoryIncomplete(error)) {
        if (historyRead || !recoverTransparentHistory) throw new ZcashSyncRequiredError()
        await recoverTransparentHistory()
        historyRead = true
        continue
      }
      if (isScanSensitiveProposalError(error)) {
        const pending = await pendingScanBlocks()
        if (pending === 0) throw error
        if (scanned || pending > MAX_TRANSFER_CATCH_UP_BLOCKS) throw new ZcashSyncRequiredError()
        await recover(pending)
      } else if (!scanned && isIncompleteCommitmentTreeError(error)) {
        await recover()
      } else {
        throw error
      }
      scanned = true
    }
  }
}
