import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { BalanceChannel } from '@/core/portfolio/balance-channel'
import type { Network } from '@/types'

let revision = 0

export function notifyBalanceChanged(
  scope: { readonly keyDomainId: string; readonly accountId: string; readonly network?: Network },
  channel: BalanceChannel = 'portfolio'
): Promise<void> {
  return chrome.runtime
    .sendMessage({
      type: 'PORTFOLIO_UPDATED',
      walletId: scope.keyDomainId,
      accountId: scope.accountId,
      network: scope.network ?? DEFAULT_NETWORK,
      channel,
      epoch: performance.timeOrigin,
      revision: ++revision
    })
    .catch(() => {})
}
