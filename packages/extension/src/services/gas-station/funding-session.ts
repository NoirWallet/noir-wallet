import type { GasStationFundingStartInput } from '@/core/gas-station/funding-task'
import type { GasStationFundingTask } from '@/core/gas-station/funding-task'
import type { Translator } from '@/i18n/translator'
import {
  GasStationFundingTaskMissingError,
  startGasStationFunding,
  waitForGasStationFundingTask
} from './funding-client'
import { isGasStationMessageKey } from './errors'
import {
  readNetworkFeeSession,
  setNetworkFeeFunding
} from '@/services/gas-station/network-fee-session'

export interface GasStationFundingOutcome {
  readonly error: string | null
  readonly task?: GasStationFundingTask
  /** The session kept its task, so confirming again resumes it instead of funding twice. */
  readonly resumable?: boolean
}

/**
 * Fund once per session, then hand the finished task to the page. The task ID is cleared only when
 * the task failed or its result was delivered; otherwise a retry could pay for the same action again.
 */
export async function runGasStationFunding(
  input: {
    readonly sessionKey: string
    /** Omitted when resuming the task already held by the session. */
    readonly start?: GasStationFundingStartInput
    readonly continue: (task: GasStationFundingTask) => Promise<void>
    readonly describeError: (cause: unknown) => string
    /** Replaces the "check Activity" copy when a completed task's continuation fails. */
    readonly describeCompletedError?: (cause: unknown) => string
    readonly t: Translator
  },
  client = { start: startGasStationFunding, wait: waitForGasStationFundingTask }
): Promise<GasStationFundingOutcome> {
  const { sessionKey, t } = input
  const release = () =>
    setNetworkFeeFunding(sessionKey, { phase: null, status: null, taskId: null, amount: null })
  let taskId = readNetworkFeeSession(sessionKey).fundingTaskId
  let finished: GasStationFundingTask | null = null
  try {
    if (!taskId) {
      if (!input.start) return { error: t('gasStation.gasRequestIncomplete') }
      setNetworkFeeFunding(sessionKey, {
        phase: 'funding',
        status: 'PENDING',
        amount: input.start.amount
      })
      taskId = (await client.start(input.start)).id
      setNetworkFeeFunding(sessionKey, { phase: 'funding', status: 'PENDING', taskId })
    }
    finished = await client.wait(
      taskId,
      task => {
        setNetworkFeeFunding(sessionKey, {
          phase:
            task.status === 'submitting' || task.gasStatus === 'SETTLED' ? 'submitting' : 'funding',
          status: task.gasStatus,
          amount: task.amount
        })
      },
      t
    )
    if (finished.status === 'failed') {
      release()
      return {
        error: isGasStationMessageKey(finished.error)
          ? t(finished.error)
          : finished.error || t('gasStation.gasRequestIncomplete')
      }
    }
    await input.continue(finished)
    release()
    return { error: null, task: finished }
  } catch (cause) {
    if (!taskId || cause instanceof GasStationFundingTaskMissingError) {
      release()
      return { error: input.describeError(cause) }
    }
    // Unfreeze the page but keep the task: it may have funded or submitted the transaction.
    setNetworkFeeFunding(sessionKey, { phase: null, status: null })
    return {
      error: finished
        ? input.describeCompletedError
          ? input.describeCompletedError(cause)
          : t('transaction.checkActivity')
        : input.describeError(cause),
      resumable: true
    }
  }
}
