import { request } from '@/lib/runtime-request'
import { isRuntimeReply } from '@/background/runtime/response'
import type { Network } from '@/types'

export async function clearEvmActivity(target: {
  readonly networkMode: Network
  readonly chainId: string
  readonly walletId: string
  readonly accountId: string
}): Promise<number> {
  const response = await request({ type: 'activity/clear', chain: 'evm', ...target })
  const count = isRuntimeReply(response) && response.ok ? response.result : undefined
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error(
      isRuntimeReply(response) && !response.ok
        ? response.error
        : 'Check the account and network and try again.'
    )
  }
  return count
}
