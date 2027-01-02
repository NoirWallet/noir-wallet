import { postExactNearIntentsQuote } from '@/services/clients/near-intents/one-click/intents-api'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { getChainAdapter } from '@/services/chains'
import type { NearTransferReview } from '@/services/chains/near/near-wallet-client'
import {
  buildNearPrivateSendRouteInput,
  describeNearPrivateSendRoute,
  nearPrivatePreparationMatches,
  type NearPrivateSendAccount
} from './near-send-routing'

const PRIVATE_PREPARE_ERROR = 'The private transfer could not be prepared.'

export function requireNearIncognitoTransfer(
  chainId: string,
  account: AccountNetworksView | null | undefined
) {
  const adapter = account && getChainAdapter({ chainId, family: 'near', account, mode: 'private' })
  if (!adapter?.intentTransaction) throw new Error(PRIVATE_PREPARE_ERROR)
  return adapter.intentTransaction
}

export interface NearPrivateSendReview {
  readonly prepared: NearTransferReview
  readonly recipient: string
  readonly amountRaw: string
  readonly depositAddress: string
  readonly deadline: string
  readonly slippageTolerance: number
  readonly quote: Awaited<ReturnType<typeof postExactNearIntentsQuote>>
}

export async function prepareNearIncognitoSend(input: {
  readonly chainId: string
  readonly assetId: string
  readonly amountRaw: string
  readonly recipient: string
  readonly account: NearPrivateSendAccount
  readonly activeAccount: AccountNetworksView | null | undefined
  readonly signal: AbortSignal
}): Promise<
  | { readonly status: 'stopped'; readonly message: string }
  | { readonly status: 'ready'; readonly review: NearPrivateSendReview }
> {
  input.signal.throwIfAborted()
  const transfer = requireNearIncognitoTransfer(input.chainId, input.activeAccount)
  const route = buildNearPrivateSendRouteInput({ ...input, source: 'incognito', now: Date.now() })
  if (!route) return { status: 'stopped', message: PRIVATE_PREPARE_ERROR }
  const quoted = describeNearPrivateSendRoute(route)
  if (!quoted.ok) return { status: 'stopped', message: quoted.message }
  if (quoted.phase !== 'quote') return { status: 'stopped', message: PRIVATE_PREPARE_ERROR }

  const quote = await postExactNearIntentsQuote(quoted.quoteRequest, input.signal)
  input.signal.throwIfAborted()
  const funded = describeNearPrivateSendRoute({ ...route, quote })
  if (!funded.ok) return { status: 'stopped', message: funded.message }
  if (funded.phase !== 'intents-deposit') {
    return { status: 'stopped', message: PRIVATE_PREPARE_ERROR }
  }

  const prepared = await transfer.buildTransaction({
    source: route.source,
    assetId: input.assetId,
    amountRaw: input.amountRaw,
    recipient: input.recipient,
    slippageTolerance: funded.quoteRequest.slippageTolerance,
    deadline: funded.quoteRequest.deadline,
    quote
  })
  const intent = prepared.graph.root.intent
  const matches = nearPrivatePreparationMatches(
    {
      assetId: intent?.primaryAmount?.assetId ?? '',
      recipient: intent?.recipient?.address ?? '',
      amountRaw: intent?.primaryAmount?.amountRaw ?? '',
      signerId: intent?.sender?.address ?? ''
    },
    funded
  )
  if (input.signal.aborted || !matches) {
    await transfer.reject(prepared.graph.root.id).catch(() => undefined)
    input.signal.throwIfAborted()
    return { status: 'stopped', message: PRIVATE_PREPARE_ERROR }
  }
  return {
    status: 'ready',
    review: {
      prepared,
      recipient: input.recipient,
      amountRaw: input.amountRaw,
      deadline: funded.quoteRequest.deadline,
      slippageTolerance: funded.quoteRequest.slippageTolerance,
      quote,
      depositAddress: funded.intentsDeposit.depositAddress
    }
  }
}
