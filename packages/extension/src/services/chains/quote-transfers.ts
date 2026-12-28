import { selectTransferOperations, transferAdapters } from './transfer-adapters'

const quoteOperations = ['estimateMaximum', 'quote', 'reject', 'reviewFee'] as const

function quoteAdapter<Client, Provider extends object, Injected extends object>(
  provider: Provider,
  withClient: (client: Client) => Injected
) {
  return Object.freeze({
    ...selectTransferOperations(provider, quoteOperations),
    withClient: (client: Client) => selectTransferOperations(withClient(client), quoteOperations)
  })
}

const { bitcoin, evm, near, solana } = transferAdapters
export const quoteTransferAdapters = Object.freeze({
  bitcoin: quoteAdapter(bitcoin, bitcoin.withClient),
  evm: quoteAdapter(evm, evm.withClient),
  near: quoteAdapter(near, near.withClient),
  solana: quoteAdapter(solana, solana.withClient)
})

const rheaOperations = [
  'estimateFee',
  'estimateContractCallFee',
  'prepareContractCall',
  'prepareRheaTransfer'
] as const

export function getRheaEvmQuoteOperations(client?: Parameters<typeof evm.withFeeClient>[0]) {
  return selectTransferOperations(client ? evm.withFeeClient(client) : evm, rheaOperations)
}
