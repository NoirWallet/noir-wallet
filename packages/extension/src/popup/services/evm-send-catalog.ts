import { parseAssetId, type ChainDefinition } from '@/core/chains/registry'
import { getConfidentialEvmChain } from '@/services/swap/providers/rhea/confidential-support'
import {
  findRheaSwapDescriptorForWalletChain,
  resolveCrossChainSendDestinationSupport
} from './cross-chain-send-assets'
import { getEnabledSwapChains } from '../../popup/pages/swap/model/catalog-loading'
import { rheaSwapClient } from '../../popup/pages/swap/client/rhea-swap-client'

export function evmSendCatalogRequest(chain: Pick<ChainDefinition, 'id' | 'family' | 'network'>) {
  const descriptor = getConfidentialEvmChain(chain)
  return descriptor
    ? { direction: 'from' as const, tokenListChainIds: [descriptor.tokenListChainId] }
    : null
}

export async function loadEvmSendCatalog(
  request: NonNullable<ReturnType<typeof evmSendCatalogRequest>>,
  isCurrent: () => boolean,
  onSettled: () => void,
  client: Pick<typeof rheaSwapClient, 'listTokens'> = rheaSwapClient
): Promise<void> {
  try {
    await client.listTokens(request)
  } catch {
    /* Unknown support remains blocked. */
  }
  if (isCurrent()) onSettled()
}

/** Reads already available single-chain catalogs without starting network requests. */
export function readEvmSendDestinationSupport(
  input: Parameters<typeof resolveCrossChainSendDestinationSupport>[0],
  client: Pick<typeof rheaSwapClient, 'readCachedTokens'> = rheaSwapClient
) {
  const local = resolveCrossChainSendDestinationSupport(input)
  if (local.status !== 'unknown' || !input.sourceAssetId) return local
  let sourceChainId: string
  try {
    sourceChainId = parseAssetId(input.sourceAssetId).chainId
  } catch {
    return local
  }
  const source = findRheaSwapDescriptorForWalletChain(sourceChainId)
  const destination = findRheaSwapDescriptorForWalletChain(input.destinationChainId)
  if (!source || !destination) return local
  return resolveCrossChainSendDestinationSupport({
    ...input,
    sourceCatalog:
      input.sourceCatalog ??
      client.readCachedTokens({
        direction: 'from',
        tokenListChainIds: [source.tokenListChainId]
      }),
    destinationCatalog:
      input.destinationCatalog ??
      client.readCachedTokens({
        direction: 'cross-chain-to',
        tokenListChainIds: [destination.tokenListChainId]
      })
  })
}

export async function loadEvmSendDestinationCatalogs(
  input: Readonly<{
    sourceChain: ChainDefinition
    destinationChains: readonly ChainDefinition[]
  }>,
  client: Pick<typeof rheaSwapClient, 'listTokens'> = rheaSwapClient
): Promise<void> {
  const source = getEnabledSwapChains([input.sourceChain])[0]
  if (!source) return
  const destinationIds = getEnabledSwapChains(input.destinationChains).map(
    destination => destination.tokenListChainId
  )
  await Promise.allSettled([
    client.listTokens({ direction: 'from', tokenListChainIds: [source.tokenListChainId] }),
    ...(destinationIds.length > 0
      ? [client.listTokens({ direction: 'cross-chain-to', tokenListChainIds: destinationIds })]
      : [])
  ])
}
