import { getZcashChainId } from '@/core/chains/registry'
import { isPositiveRaw } from '@/core/transactions/confidential-funding-binding'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import type {
  CreateExternalShieldDepositInput,
  ExternalShieldDepositScope
} from '@/services/confidential'
import type { PrepareConfidentialFundingInput } from '@/services/confidential/confidential-funding-route'
import type { ShieldCatalogToken, ShieldDappCatalog } from './catalog'
import type { readShieldReceiveRequest, readShieldTransferRequest } from './requests'

export type ShieldReceiveRequest = ReturnType<typeof readShieldReceiveRequest>
export type ShieldTransferRequest = ReturnType<typeof readShieldTransferRequest>

export function parseShieldAmount(amount: string, decimals: number): string {
  let amountRaw: string
  try {
    amountRaw = parseDisplayUnitAmount(amount, decimals)
  } catch {
    throw new Error('Shield amount is invalid.')
  }
  if (!isPositiveRaw(amountRaw)) throw new Error('Shield amount is invalid.')
  return amountRaw
}

function fundingAsset(token: ShieldCatalogToken) {
  return {
    chainId: token.chainId,
    chainName: token.blockchain,
    assetId: token.assetId,
    protocolAssetId: token.protocolAssetId
  }
}

function fundingScope(scope: ExternalShieldDepositScope) {
  return {
    network: scope.network,
    keyDomainId: scope.keyDomainId,
    accountId: scope.accountId
  }
}

export function buildShieldReceiveRoute(
  catalog: ShieldDappCatalog,
  input: ShieldReceiveRequest & { readonly scope: ExternalShieldDepositScope }
) {
  const source = catalog.resolveToken(input.source.chainId, input.source.assetId)
  const amountRaw = parseDisplayUnitAmount(input.amount, source.decimals)
  const zcash = source.chainId === getZcashChainId(input.scope.network)
  if (!zcash && !source.chainId.startsWith('eip155:')) throw new Error('Shield chain is invalid.')
  if (!isPositiveRaw(amountRaw)) throw new Error('Shield amount is invalid.')
  const funding = {
    ...fundingScope(input.scope),
    source: { ...fundingAsset(source), amountRaw },
    slippageBps: 50
  }
  if (zcash) return { kind: 'zcash' as const, source, amountRaw, funding }
  const chainName = catalog.productChains().resolve(source.chainId).displayName
  return {
    kind: 'receive' as const,
    source,
    amountRaw,
    chainName,
    funding: {
      ...funding,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      destination: fundingAsset(source)
    } satisfies PrepareConfidentialFundingInput
  }
}

export function buildShieldDepositFunding(
  catalog: ShieldDappCatalog,
  route: Extract<ShieldReceiveRoute, { kind: 'zcash' }>,
  refundAddress: string,
  requestId: string
) {
  const chainName = catalog.productChains().resolve(route.source.chainId).displayName
  return {
    ...route.funding,
    source: { ...route.funding.source, chainName },
    refundAddress,
    requestId
  } satisfies CreateExternalShieldDepositInput
}

export function buildShieldTransferRoute(
  catalog: ShieldDappCatalog,
  input: ShieldTransferRequest & { readonly scope: ExternalShieldDepositScope },
  source: ShieldCatalogToken
) {
  const destination = catalog.resolveTransferDestinationToken(source, input.destination.chainId)
  const recipient =
    input.destination.kind === 'confidential'
      ? input.destination.accountId
      : catalog.publicRecipient(destination.chainId, input.destination.address)
  const amountRaw = parseShieldAmount(input.amount, source.decimals)
  const chains = catalog.productChains()
  const funding: PrepareConfidentialFundingInput = {
    ...fundingScope(input.scope),
    sourceDomain: 'shield',
    source: { ...fundingAsset(source), amountRaw },
    destination: fundingAsset(destination),
    slippageBps: 50,
    ...(input.destination.kind === 'confidential'
      ? {
          operation: 'confidential-transfer',
          destinationDomain: 'shield',
          confidentialRecipient: recipient
        }
      : { operation: 'withdraw', destinationDomain: 'public', externalRecipient: recipient })
  }
  return { kind: 'transfer' as const, source, destination, amountRaw, recipient, chains, funding }
}

export type ShieldReceiveRoute = ReturnType<typeof buildShieldReceiveRoute>
export type ShieldTransferRoute = ReturnType<typeof buildShieldTransferRoute>
