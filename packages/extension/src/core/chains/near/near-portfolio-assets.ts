import {
  supportsNearPrivateExecution,
  type NearPrivateExecutionWalletSource
} from './execution-capability'

export const NEAR_PORTFOLIO_INVENTORY_LIMIT = 2_048
export const NEAR_MAINNET_CHAIN_ID = 'near:mainnet'
export const NEAR_MAINNET_NATIVE_ASSET_ID = `${NEAR_MAINNET_CHAIN_ID}/slip44:397`
const NEAR_CHAIN_BRIDGE_PROTOCOL_PREFIX = '1cs_v1:near:nep141:'

const NEAR_CONTRACT_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/

export function isNearBridgeFungibleContract(contractId: string): boolean {
  return contractId.includes('.omft.') || contractId.includes('.omdep.')
}

export function decodeNearContractId(reference: string): string {
  return reference.replace(/%5F/gi, '_')
}

export function encodeNearContractReference(contractId: string): string {
  return contractId.replace(/_/g, '%5F')
}

export function nearFungibleAssetId(chainId: string, contractId: string): string {
  return `${chainId}/nep141:${encodeNearContractReference(contractId)}`
}

export const NEAR_WRAPPED_PROTOCOL_ASSET_ID = 'nep141:wrap.near'
export const NEAR_MAINNET_WRAPPED_ASSET_ID = nearFungibleAssetId(NEAR_MAINNET_CHAIN_ID, 'wrap.near')

/** On-chain wNEAR uses the same Intents asset as native NEAR. */
export function isNearWrappedProtocolAsset(assetId: string, protocolAssetId: string): boolean {
  return (
    assetId === NEAR_MAINNET_WRAPPED_ASSET_ID && protocolAssetId === NEAR_WRAPPED_PROTOCOL_ASSET_ID
  )
}

/** NEAR account id that can appear in the fungible portfolio, including bridge contracts. */
export function isNearPortfolioContractId(contractId: string): boolean {
  return contractId.length >= 2 && contractId.length <= 64 && NEAR_CONTRACT_PATTERN.test(contractId)
}

export function isNearFungibleContractId(contractId: string): boolean {
  return isNearPortfolioContractId(contractId) && !isNearBridgeFungibleContract(contractId)
}

/**
 * Contract id for a NEAR-chain 1Click fungible id.
 * Bare `nep141:` ids and every other chain stay unparsed.
 */
export function parseNearChainBridgeProtocolAssetId(protocolAssetId: string): string | null {
  if (!protocolAssetId.startsWith(NEAR_CHAIN_BRIDGE_PROTOCOL_PREFIX)) return null
  const contractId = protocolAssetId.slice(NEAR_CHAIN_BRIDGE_PROTOCOL_PREFIX.length)
  return isNearPortfolioContractId(contractId) ? contractId : null
}

/**
 * Protocol id used for a NEAR quote, shield, deposit, or withdraw.
 * A bridge contract uses the catalog `1cs_v1:near:` id only when that id names the same contract.
 */
export function nearOperationProtocolAssetId(input: {
  readonly contractId: string
  readonly catalogProtocolAssetId?: string | null
}): string | null {
  if (!isNearPortfolioContractId(input.contractId)) return null
  if (!isNearBridgeFungibleContract(input.contractId)) return `nep141:${input.contractId}`
  if (!input.catalogProtocolAssetId) return null
  return parseNearChainBridgeProtocolAssetId(input.catalogProtocolAssetId) === input.contractId
    ? input.catalogProtocolAssetId
    : null
}

/**
 * NEAR wallet asset for an operation protocol id.
 * Bare `nep141:*.omft.near` and `nep141:*.omdep.near` stay unmapped.
 */
export function nearOperationWalletAssetId(protocolAssetId: string): string | null {
  const bridgeContract = parseNearChainBridgeProtocolAssetId(protocolAssetId)
  if (bridgeContract) {
    if (
      !isNearBridgeFungibleContract(bridgeContract) ||
      nearOperationProtocolAssetId({
        contractId: bridgeContract,
        catalogProtocolAssetId: protocolAssetId
      }) !== protocolAssetId
    ) {
      return null
    }
    return nearFungibleAssetId(NEAR_MAINNET_CHAIN_ID, bridgeContract)
  }
  return nearConfidentialPortfolioAssetId(protocolAssetId)
}

/** Intents id for a NEAR wallet asset that is not a bridge contract. Catalog icons for those assets use this id. */
export function nearProtocolAssetIdFromWalletAsset(assetId: string): string | null {
  const marker = '/nep141:'
  const split = assetId.indexOf(marker)
  if (!assetId.startsWith('near:') || split <= 'near:'.length) return null
  const contractId = decodeNearContractId(assetId.slice(split + marker.length))
  if (!isNearFungibleContractId(contractId)) return null
  return `nep141:${contractId}`
}

/** Intents `nep141:` id for a NEAR chain asset. Bridge omft and omdep contracts stay on their origin protocol id. */
export function nearConfidentialPortfolioAssetId(protocolAssetId: string): string | null {
  if (!protocolAssetId.startsWith('nep141:')) return null
  const contractId = protocolAssetId.slice('nep141:'.length)
  if (contractId === 'wrap.near') return NEAR_MAINNET_NATIVE_ASSET_ID
  if (!isNearFungibleContractId(contractId)) return null
  return nearFungibleAssetId(NEAR_MAINNET_CHAIN_ID, contractId)
}

export interface NearPortfolioTokenCandidate {
  readonly contractId: string
  readonly assetId: string
  readonly symbol: string
  readonly decimals: number
  readonly name: string
  readonly iconUrl?: string
  readonly discovered: boolean
}

export interface NearPortfolioPrivateExecution {
  readonly walletSource: NearPrivateExecutionWalletSource
  readonly accountIndex: number
  readonly address?: string | null
}

function privateExecutionSource(
  execution: NearPortfolioPrivateExecution
): NearPrivateExecutionWalletSource {
  return execution.walletSource.kind === 'private-key'
    ? {
        kind: 'private-key',
        chainFamily: execution.walletSource.chainFamily,
        accountIndex: execution.accountIndex
      }
    : execution.walletSource
}

/** Hardware and other accounts without a NEAR PEA do not contribute a private on-chain balance. */
export function nearPortfolioPrivateAccountId(
  execution: NearPortfolioPrivateExecution | undefined,
  mainAccountId: string
): string | null {
  const address = execution?.address
  if (!execution || !address || !/^[0-9a-f]{64}$/.test(address) || address === mainAccountId) {
    return null
  }
  return supportsNearPrivateExecution(privateExecutionSource(execution)) ? address : null
}

function acceptToken(
  selected: NearPortfolioTokenCandidate[],
  seen: Set<string>,
  token: NearPortfolioTokenCandidate,
  limit: number
): boolean {
  if (selected.length >= limit) return false
  if (seen.has(token.contractId) || !isNearPortfolioContractId(token.contractId)) return true
  seen.add(token.contractId)
  selected.push(token)
  return true
}

/**
 * Token definitions passed to the balance reader.
 * Priority: user-enabled, then non-zero holdings, then bundled and registered tokens.
 */
export function selectNearPortfolioTokens(input: {
  readonly userEnabled: readonly NearPortfolioTokenCandidate[]
  readonly holdings: readonly NearPortfolioTokenCandidate[]
  readonly bundled: readonly NearPortfolioTokenCandidate[]
  readonly registered: readonly NearPortfolioTokenCandidate[]
  readonly limit?: number
}): readonly NearPortfolioTokenCandidate[] {
  const limit = input.limit ?? NEAR_PORTFOLIO_INVENTORY_LIMIT
  const selected: NearPortfolioTokenCandidate[] = []
  const seen = new Set<string>()
  for (const group of [input.userEnabled, input.holdings, input.bundled, input.registered]) {
    for (const token of group) {
      if (!acceptToken(selected, seen, token, limit)) {
        return Object.freeze(selected)
      }
    }
  }
  return Object.freeze(selected)
}
