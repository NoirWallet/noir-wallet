import { request } from '@/lib/runtime-request'
import { runtimeReplyRecord } from '@/background/runtime/response'
import type {
  CurrentDAppEvmNetworkSelectionContext,
  CurrentDAppEvmNetworkState
} from '@/background/dapp/connections/wallet-dapp-evm-networks'

export type { CurrentDAppEvmNetworkState }

type DAppNetworkReply = {
  success?: unknown
  error?: unknown
  state?: CurrentDAppEvmNetworkState
}

function networkReplyError(response: DAppNetworkReply, fallback: string): string {
  return typeof response.error === 'string' ? response.error : fallback
}

export async function readCurrentDAppEvmNetworks(): Promise<CurrentDAppEvmNetworkState | null> {
  const response = runtimeReplyRecord(
    await request({ type: 'dapp/connections', action: 'networks', chain: 'evm' })
  ) as DAppNetworkReply
  if (!response || response.error || !response.state) {
    throw new Error(networkReplyError(response, 'Unable to load site networks'))
  }
  return response.state
}

export async function selectCurrentDAppEvmNetwork(
  chainId: string,
  selectionContext: CurrentDAppEvmNetworkSelectionContext
): Promise<CurrentDAppEvmNetworkState> {
  const response = runtimeReplyRecord(
    await request({
      type: 'dapp/connections',
      action: 'network',
      chain: 'evm',
      chainId,
      selectionContext
    })
  ) as DAppNetworkReply
  if (response?.success !== true || !response.state) {
    throw new Error(networkReplyError(response, 'Unable to switch site network'))
  }
  return response.state
}
