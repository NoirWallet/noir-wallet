// Finding a recovery phrase's BSC tasks on chain. A device restored from the phrase has no record of
// the tasks another device made, and counts task numbers from 0 again.

import { TASK_FUNDING_MAX_LEGS } from '@/core/services/task-funding'
import { MAX_BIP32_INDEX } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import type { EvmAccountState } from '@noir-wallet/bsc-trade'

// A funded task has at most this many addresses, so a scan reads legs 0 to 9 of each task number.
export const TASK_RECOVERY_LEGS = TASK_FUNDING_MAX_LEGS
// The scan stops after this many task numbers in a row with nothing on chain.
export const TASK_RECOVERY_EMPTY_RUN = 20

export type TaskSequenceUse =
  | Readonly<{ use: 'empty' }>
  // `legCount` runs to the last address with anything on chain.
  | Readonly<{ use: 'used' | 'holds'; legCount: number }>

/**
 * What a task number's addresses show on chain: empty when none ever sent a transaction or holds
 * BNB, holds when one holds more BNB than sending it costs, which a return to Shield can still
 * move, and used otherwise.
 */
export function classifyTaskSequence(
  accounts: readonly EvmAccountState[],
  sweepFeeWei: bigint
): TaskSequenceUse {
  let last = -1
  let holds = false
  accounts.forEach((account, legIndex) => {
    const balance = BigInt(account.balance)
    if (account.nonce > 0 || balance > 0n) last = legIndex
    if (balance > sweepFeeWei) holds = true
  })
  if (last < 0) return Object.freeze({ use: 'empty' })
  return Object.freeze({ use: holds ? 'holds' : 'used', legCount: last + 1 })
}

export interface TaskRecoveryScan {
  // The last task number looked at.
  readonly scannedThrough: number
  // The highest task number in use; null when none was.
  readonly highestUsed: number | null
  // Task numbers whose addresses still hold BNB, with their addresses up to the last one used.
  readonly holding: readonly Readonly<{ taskSequence: number; addresses: readonly string[] }>[]
}

/**
 * Reads task numbers from `fromSequence` up until TASK_RECOVERY_EMPTY_RUN in a row are empty. A
 * `known` task number, one this device funded, counts as used without a read. Each task number's
 * addresses are read in one request, two task numbers at a time. A read that fails fails the scan.
 */
export async function scanEvmTaskSequences(
  input: Readonly<{
    fromSequence: number
    known: ReadonlySet<number>
    sweepFeeWei: bigint
    derive: (taskSequences: readonly number[]) => Promise<readonly (readonly string[])[]>
    readAccounts: (addresses: readonly string[]) => Promise<readonly EvmAccountState[]>
  }>
): Promise<TaskRecoveryScan> {
  const holding: { taskSequence: number; addresses: readonly string[] }[] = []
  let sequence = input.fromSequence
  let scannedThrough = input.fromSequence - 1
  let highestUsed: number | null = null
  let empties = 0
  while (empties < TASK_RECOVERY_EMPTY_RUN && sequence <= MAX_BIP32_INDEX) {
    if (input.known.has(sequence)) {
      scannedThrough = highestUsed = sequence
      empties = 0
      sequence += 1
      continue
    }
    // A second task number goes along only when it is read whatever the first one shows.
    const pair =
      empties <= TASK_RECOVERY_EMPTY_RUN - 2 &&
      sequence < MAX_BIP32_INDEX &&
      !input.known.has(sequence + 1)
    const sequences = pair ? [sequence, sequence + 1] : [sequence]
    const addresses = await input.derive(sequences)
    const reads = await Promise.all(addresses.map(legs => input.readAccounts(legs)))
    sequences.forEach((taskSequence, index) => {
      const legs = addresses[index]
      const accounts = reads[index]
      if (!legs || !accounts || accounts.length !== legs.length) {
        throw new Error('Task addresses were not read')
      }
      const found = classifyTaskSequence(accounts, input.sweepFeeWei)
      scannedThrough = taskSequence
      if (found.use === 'empty') {
        empties += 1
        return
      }
      empties = 0
      highestUsed = taskSequence
      if (found.use === 'holds') {
        holding.push({ taskSequence, addresses: legs.slice(0, found.legCount) })
      }
    })
    sequence += sequences.length
  }
  return Object.freeze({ scannedThrough, highestUsed, holding: Object.freeze(holding) })
}
