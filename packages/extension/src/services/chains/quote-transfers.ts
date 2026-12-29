import { selectTransferOperations, transferAdapters } from './transfer-adapters'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import type { SwapExecution } from '@/services/clients/crosschain-dex/protocol'
import type { liveFeePolicy } from '@/services/send/network-fee-presentation'

const quoteOperations = ['estimateMaximum', 'quote', 'reject', 'reviewFee'] as const

type QuoteFeeCapabilities = Readonly<{ tiers?: keyof typeof liveFeePolicy; gasStation?: true }>

function quoteAdapter<
  Client,
  Provider extends object,
  Injected extends object,
  const Kinds extends readonly SwapExecution['kind'][]
>(
  provider: Provider,
  withClient: (client: Client) => Injected,
  rheaKinds: Kinds,
  fee?: QuoteFeeCapabilities
) {
  return Object.freeze({
    ...selectTransferOperations(provider, quoteOperations),
    rheaKinds: Object.freeze(rheaKinds),
    fee: fee && Object.freeze(fee),
    withClient: (client: Client) => selectTransferOperations(withClient(client), quoteOperations)
  })
}

const { bitcoin, evm, near, solana } = transferAdapters
export const quoteTransferAdapters = Object.freeze({
  bitcoin: quoteAdapter(bitcoin, bitcoin.withClient, ['bitcoin-transfer'], { tiers: 'bitcoin' }),
  evm: quoteAdapter(evm, evm.withClient, ['evm-transaction', 'evm-signature'], {
    tiers: 'evm',
    gasStation: true
  }),
  near: quoteAdapter(near, near.withClient, ['near-transaction-batch'], { gasStation: true }),
  solana: quoteAdapter(solana, solana.withClient, ['solana-transaction'])
} satisfies Record<WalletOwnedQuoteAsset['family'], object>)

type QuoteAdapters = typeof quoteTransferAdapters
type QuoteFamily = keyof QuoteAdapters
type RheaQuoteFamily<Kind> = {
  [Family in QuoteFamily]: Extract<Kind, QuoteAdapters[Family]['rheaKinds'][number]> extends never
    ? never
    : Family
}[QuoteFamily]

export function isQuoteTransferFamily(family: unknown): family is QuoteFamily {
  return (
    typeof family === 'string' &&
    Object.prototype.hasOwnProperty.call(quoteTransferAdapters, family)
  )
}

export function getQuoteFeeCapabilities(family: unknown) {
  return isQuoteTransferFamily(family) ? quoteTransferAdapters[family].fee : undefined
}

export function matchesRheaQuoteSource<Kind extends SwapExecution['kind']>(
  source: WalletOwnedQuoteAsset,
  kind: Kind
): source is Extract<WalletOwnedQuoteAsset, { family: RheaQuoteFamily<Kind> }> {
  if (!isQuoteTransferFamily(source.family)) return false
  const chainFamily = source.chain?.chain.family
  if (chainFamily !== undefined && chainFamily !== source.family) return false
  const kinds: readonly SwapExecution['kind'][] = quoteTransferAdapters[source.family].rheaKinds
  return kinds.includes(kind)
}

const rheaOperations = [
  'estimateFee',
  'estimateContractCallFee',
  'prepareContractCall',
  'prepareRheaTransfer'
] as const

export function getRheaEvmQuoteOperations(client?: Parameters<typeof evm.withFeeClient>[0]) {
  return selectTransferOperations(client ? evm.withFeeClient(client) : evm, rheaOperations)
}
