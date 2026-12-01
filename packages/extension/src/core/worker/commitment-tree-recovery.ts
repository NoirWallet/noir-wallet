export function isIncompleteCommitmentTreeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('CommitmentTree(Query(TreeIncomplete')
}

export async function runWithCommitmentTreeRecovery<T>({
  refresh,
  recover,
  operation
}: {
  refresh: () => Promise<void>
  recover: () => Promise<void>
  operation: () => Promise<T>
}): Promise<T> {
  await refresh()

  try {
    return await operation()
  } catch (error) {
    if (
      !isIncompleteCommitmentTreeError(error) &&
      !(error instanceof Error && error.name === 'TransparentHistoryIncomplete')
    ) {
      throw error
    }

    await recover()
    return operation()
  }
}
