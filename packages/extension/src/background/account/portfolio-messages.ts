import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createAssets } from './handlers/assets'
import { createBitcoinBalances } from './handlers/bitcoin-balances'
import { createRoot } from './handlers/root'
import type { PortfolioMessageHandlerDeps } from './handlers/portfolio-support'
import { createUser } from './handlers/user'
import type { PortfolioMessageType } from './portfolio-message-types'

export type { PortfolioMessageHandlerDeps } from './handlers/portfolio-support'

export function createPortfolioMessageHandlers(deps: PortfolioMessageHandlerDeps): MessageHandlers {
  return {
    ...createAssets(deps),
    ...createBitcoinBalances(deps),
    ...createRoot(deps),
    ...createUser(deps)
  } satisfies Record<PortfolioMessageType, MessageHandler>
}
