import type {
  GasStationFundingStartInput,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'
import { parseTransactionGraph } from '@/core/transactions/domain'
import { english, type Translator } from '@/i18n/translator'
import { GasStationError, gasStationFailureText, isGasStationMessageKey } from './errors'
import type { TransferSubmission } from '@/services/chains/wallet-runtime-client'

export function getFundedTransfer(task?: GasStationFundingTask | null): TransferSubmission | null {
  const result = task?.result
  if (result?.kind !== 'public-send' || !result.graph) return null
  return {
    status: result.status === 'signed-pending-broadcast' ? result.status : 'broadcast',
    graph: parseTransactionGraph(result.graph)
  }
}

async function sendFundingMessage(message: Record<string, unknown>): Promise<unknown> {
  const response: unknown = await chrome.runtime.sendMessage(message)
  if (!response || typeof response !== 'object') {
    throw new GasStationError('gasStation.fundingUnavailable')
  }
  if ('error' in response && typeof response.error === 'string') {
    throw new GasStationError(
      isGasStationMessageKey(response.error) ? response.error : 'gasStation.fundingUnavailable'
    )
  }
  if (!('result' in response)) throw new GasStationError('gasStation.fundingUnavailable')
  return response.result
}

export async function startGasStationFunding(
  input: GasStationFundingStartInput
): Promise<GasStationFundingTask> {
  return (await sendFundingMessage({
    type: 'GAS_STATION_FUNDING_START',
    input
  })) as GasStationFundingTask
}

export async function readGasStationFundingTask(
  taskId: string
): Promise<GasStationFundingTask | null> {
  return (await sendFundingMessage({
    type: 'GAS_STATION_FUNDING_GET',
    taskId
  })) as GasStationFundingTask | null
}

export class GasStationFundingTaskMissingError extends GasStationError {
  constructor() {
    super('gasStation.fundingTaskUnavailable')
    this.name = 'GasStationFundingTaskMissingError'
  }
}

export async function waitForGasStationFundingTask(
  taskId: string,
  onStatus: (task: GasStationFundingTask) => void,
  t: Translator = english
): Promise<GasStationFundingTask> {
  for (;;) {
    const task = await readGasStationFundingTask(taskId)
    if (!task) throw new GasStationFundingTaskMissingError()
    onStatus(task)
    if (task.status === 'failed') {
      const error =
        task.gasStatus === 'RELEASED'
          ? t('gasStation.gasRequestReleased')
          : task.gasStatus === 'SETTLED'
            ? t('transaction.checkActivity')
            : gasStationFailureText(task.error, t, t('gasStation.gasRequestIncomplete'))
      return { ...task, error }
    }
    if (task.status === 'completed' || task.status === 'awaiting-signature') {
      return task
    }
    await new Promise(resolve => setTimeout(resolve, 1_000))
  }
}
