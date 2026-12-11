import type { MessageHandler, MessageHandlers } from '@/background/message-dispatch'
import { createRefreshAssets } from '@/background/swap/handlers/refresh-assets'
import { createRheaTokens } from '@/background/swap/handlers/rhea-tokens'
import { createTokens } from '@/background/swap/handlers/tokens'
import { createCombinedEvm } from '@/background/swap/handlers/combined-evm'
import { createContinuation } from '@/background/swap/handlers/continuation'
import { createEvm } from '@/background/swap/handlers/evm'
import { createSignature } from '@/background/swap/handlers/signature'
import { createIntentsProgress } from '@/background/swap/handlers/intents'
import { createNear } from '@/background/swap/handlers/near'
import { createQuote } from '@/background/swap/handlers/quote'
import { createSolana } from '@/background/swap/handlers/solana'
import { createSubmission } from '@/background/swap/handlers/submission'
import type { SwapMessageHandlerDeps } from '@/background/swap/handlers/support'
import type {
  SwapSessionMessageType,
  SwapTrustedMessageType
} from '@/background/swap/message-types'

export type { SwapMessageHandlerDeps } from '@/background/swap/handlers/support'

export function createSwapMessageHandlers(deps: SwapMessageHandlerDeps): {
  session: MessageHandlers
  trusted: MessageHandlers
} {
  return {
    session: {
      ...createCombinedEvm(deps),
      ...createContinuation(deps),
      ...createIntentsProgress(deps)
    } satisfies Record<SwapSessionMessageType, MessageHandler>,
    trusted: {
      ...createTokens(deps),
      ...createRheaTokens(deps),
      ...createRefreshAssets(deps),
      ...createQuote(deps),
      ...createEvm(deps),
      ...createSignature(deps),
      ...createSolana(deps),
      ...createNear(deps),
      ...createSubmission(deps)
    } satisfies Record<SwapTrustedMessageType, MessageHandler>
  }
}
