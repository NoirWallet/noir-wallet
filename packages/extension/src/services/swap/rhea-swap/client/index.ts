import { createCatalogClient } from './catalog'
import { createEvmClient } from './evm'
import { createNearClient } from './near'
import { createQuoteClient } from './quote'
import { createSolanaClient } from './solana'
import { createSubmissionClient } from './submission'
import type { RuntimeMessenger } from './transport'

export { RheaSwapClientError, getRheaSwapErrorMessage, getRheaSwapQuoteFailure } from './errors'
export { getRheaSwapProviderPresentation, isInternalSwapProvider } from './presentation'
export type { RuntimeMessenger } from './transport'

export function createRheaSwapClient(send: RuntimeMessenger) {
  return Object.freeze({
    ...createCatalogClient(send),
    ...createQuoteClient(send),
    ...createEvmClient(send),
    ...createSolanaClient(send),
    ...createNearClient(send),
    ...createSubmissionClient(send)
  })
}
