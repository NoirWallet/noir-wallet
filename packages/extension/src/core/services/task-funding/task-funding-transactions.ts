import type { SolanaTransactionSummary } from '@/core/keyring/domain/signing-summary'

export type TaskLegTransactionExpectation =
  | Readonly<{
      kind: 'sweep'
      leg: string
      recipient: string
      lamports: string
      feeLamports: string
    }>
  | Readonly<{ kind: 'close'; leg: string; accounts: readonly string[] }>
  // A swap may fund only the leg's own token accounts, such as its wrapped SOL account.
  | Readonly<{ kind: 'swap'; leg: string; ownTokenAccounts: readonly string[] }>

const COMPUTE_BUDGET_KINDS = new Set(['compute-unit-limit', 'compute-unit-price'])

/**
 * Checks the wallet's own decoding of a task leg transaction before the leg key signs it. Sweeps
 * and closes are built by the wallet, so every instruction must be the expected one; a swap comes
 * from the swap service, so it only has to be signed and paid by the leg alone, pass simulation,
 * and must not delegate, hand over authority, or release token accounts to anyone else.
 */
export function assertTaskLegTransaction(
  summary: SolanaTransactionSummary,
  expected: TaskLegTransactionExpectation
): void {
  const fields = summary.fields
  if (
    fields.feePayer !== expected.leg ||
    fields.requiredSigners.length !== 1 ||
    fields.requiredSigners[0] !== expected.leg
  ) {
    throw new Error('Task leg transaction must be paid and signed by the leg alone')
  }
  if (fields.simulationStatus !== 'succeeded' || fields.feeLamports === null) {
    throw new Error('Task leg transaction did not pass simulation')
  }
  const instructions = fields.instructions.map(instruction => instruction.interpretation)
  if (expected.kind === 'sweep') {
    const transfers = instructions.filter(item => item.kind === 'system-transfer')
    const transfer = transfers[0]
    if (
      fields.feeLamports !== expected.feeLamports ||
      transfers.length !== 1 ||
      transfer?.kind !== 'system-transfer' ||
      transfer.from !== expected.leg ||
      transfer.to !== expected.recipient ||
      transfer.lamports !== expected.lamports ||
      instructions.some(
        item => item.kind !== 'system-transfer' && !COMPUTE_BUDGET_KINDS.has(item.kind)
      )
    ) {
      throw new Error('Task leg sweep does not match the planned transfer')
    }
    return
  }
  if (expected.kind === 'close') {
    const closed = instructions.flatMap(item =>
      item.kind === 'spl-token-close-account' &&
      item.owner === expected.leg &&
      item.destination === expected.leg
        ? [item.account]
        : []
    )
    if (
      instructions.some(
        item => item.kind !== 'spl-token-close-account' && !COMPUTE_BUDGET_KINDS.has(item.kind)
      ) ||
      closed.length !== expected.accounts.length ||
      new Set(closed).size !== closed.length ||
      expected.accounts.some(account => !closed.includes(account))
    ) {
      throw new Error('Task leg close does not match the planned accounts')
    }
    return
  }
  if (
    instructions.some(
      item =>
        item.kind === 'spl-token-approve' ||
        item.kind === 'spl-token-set-authority' ||
        (item.kind === 'spl-token-close-account' && item.destination !== expected.leg) ||
        (item.kind === 'system-transfer' &&
          item.from === expected.leg &&
          item.to !== expected.leg &&
          !expected.ownTokenAccounts.includes(item.to))
    )
  ) {
    throw new Error('Task leg swap moves funds or authority away from the leg')
  }
}
