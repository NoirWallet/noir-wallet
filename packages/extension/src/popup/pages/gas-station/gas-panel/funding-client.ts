import type { GasStationFundingStartInput } from '@/background/gas-station-funding-coordinator'
import type { GasStationFundingTask } from '@/background/gas-station-funding-task'

async function sendFundingMessage(message: Record<string, unknown>): Promise<unknown> {
  const response: unknown = await chrome.runtime.sendMessage(message)
  if (!response || typeof response !== 'object') {
    throw new Error('Gas Station funding is unavailable')
  }
  if ('error' in response && typeof response.error === 'string') {
    throw new Error(response.error)
  }
  if (!('result' in response)) throw new Error('Gas Station funding is unavailable')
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

export class GasStationFundingTaskMissingError extends Error {
  constructor() {
    super('Gas Station funding task is unavailable')
    this.name = 'GasStationFundingTaskMissingError'
  }
}

export async function waitForGasStationFundingTask(
  taskId: string,
  onStatus: (task: GasStationFundingTask) => void
): Promise<GasStationFundingTask> {
  for (;;) {
    const task = await readGasStationFundingTask(taskId)
    if (!task) throw new GasStationFundingTaskMissingError()
    onStatus(task)
    if (
      task.status === 'completed' ||
      task.status === 'failed' ||
      task.status === 'awaiting-signature'
    ) {
      return task
    }
    await new Promise(resolve => setTimeout(resolve, 1_000))
  }
}
