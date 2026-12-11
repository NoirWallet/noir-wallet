import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { BalanceStore } from '@/store/balance/background'
import type { MessageHandler } from '@/background/message-dispatch'
import type { PortfolioMessageHandlerDeps } from '@/background/account/handlers/portfolio-support'

export function createBitcoinBalances(deps: PortfolioMessageHandlerDeps) {
  const { balanceStore } = deps
  const handleBalances: MessageHandler<Parameters<BalanceStore['route']>[0]> = (
    message,
    _sender,
    sendResponse
  ) => balanceStore.route(message, sendResponse)
  return {
    'account/bitcoin-balances||': handleBalances
  } satisfies Record<string, MessageHandler>
}

export const bitcoinBalancesRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'account/bitcoin-balances',
    auth: 'none',
    action: '',
    chain: '',
    handler: 'account/bitcoin-balances||',
    parsed: true,
    keepPayloadAction: false
  }
]
