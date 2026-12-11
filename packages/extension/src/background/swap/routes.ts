import { quoteRoutes } from './handlers/quote'
import { tokensRoutes } from './handlers/tokens'
import { rheaTokensRoutes } from './handlers/rhea-tokens'
import { refreshAssetsRoutes } from './handlers/refresh-assets'
import { evmRoutes } from './handlers/evm'
import { signatureRoutes } from './handlers/signature'
import { solanaRoutes } from './handlers/solana'
import { nearRoutes } from './handlers/near'
import { submissionRoutes } from './handlers/submission'
import { combinedEvmRoutes } from './handlers/combined-evm'
import { continuationRoutes } from './handlers/continuation'
import { intentsRoutes } from './handlers/intents'
import { approvalRoutes } from './handlers/approval'

export const swapRuntimeRoutes = [
  ...quoteRoutes,
  ...tokensRoutes,
  ...rheaTokensRoutes,
  ...refreshAssetsRoutes,
  ...evmRoutes,
  ...signatureRoutes,
  ...solanaRoutes,
  ...nearRoutes,
  ...submissionRoutes,
  ...combinedEvmRoutes,
  ...continuationRoutes,
  ...intentsRoutes,
  ...approvalRoutes
] as const
