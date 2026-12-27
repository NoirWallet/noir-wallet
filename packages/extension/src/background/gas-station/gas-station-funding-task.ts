import {
  isGasStationFundingTask,
  type GasStationFundingTask
} from '@/core/gas-station/funding-task'

export const GAS_STATION_FUNDING_TASKS_KEY = 'gas_station_funding_tasks_v1'
export const GAS_STATION_FUNDING_ALARM = 'gas-station-funding'

export async function readGasStationFundingTasks(
  storage: Pick<typeof chrome.storage.local, 'get'> = chrome.storage.local
): Promise<GasStationFundingTask[]> {
  const stored = await storage.get(GAS_STATION_FUNDING_TASKS_KEY)
  const value = stored[GAS_STATION_FUNDING_TASKS_KEY]
  if (!Array.isArray(value)) return []
  return value.filter(isGasStationFundingTask).map(task => {
    const prior = task.continuation
    if (prior.kind !== 'swap' || prior.approvalMode !== undefined) return task
    const approvalMode =
      'isHardwareWallet' in prior && prior.isHardwareWallet === false
        ? 'combined'
        : 'isLedgerWallet' in prior && prior.isLedgerWallet === true
          ? 'hosted'
          : 'unavailable'
    return { ...task, continuation: { ...prior, approvalMode } }
  })
}

export async function writeGasStationFundingTasks(
  tasks: readonly GasStationFundingTask[],
  storage: Pick<typeof chrome.storage.local, 'set'> = chrome.storage.local
): Promise<void> {
  await storage.set({ [GAS_STATION_FUNDING_TASKS_KEY]: tasks })
}
