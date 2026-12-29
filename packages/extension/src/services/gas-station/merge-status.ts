import { waitForDelayOrAbort } from '@/lib/async-utils'
import type { GasStationApi, MergeRecord } from './api/endpoints'
import { isGasStationMergeTerminal } from './history-status'

const MERGE_POLL_MS = 1_000
const MERGE_POLL_LIMIT = 20

export async function waitForGasStationMerge(
  api: Pick<GasStationApi, 'merge'>,
  id: string
): Promise<MergeRecord> {
  let latest = await api.merge(id)
  for (let attempt = 0; attempt < MERGE_POLL_LIMIT; attempt++) {
    if (isGasStationMergeTerminal(latest.status)) return latest
    await waitForDelayOrAbort(MERGE_POLL_MS)
    latest = await api.merge(id)
  }
  return latest
}
