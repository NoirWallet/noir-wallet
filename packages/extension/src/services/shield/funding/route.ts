import {
  parseAssetId,
  parseChainId,
  getZcashChainId,
  type AssetRegistry
} from '@/core/chains/registry'
import { getEvmNetworkConfig } from '@/config/networks'
import type { ChainId } from '@/core/chains/domain'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import {
  nearOperationWalletAssetId,
  nearConfidentialPortfolioAssetId,
  isNearWrappedProtocolAsset
} from '@/core/chains/near/near-portfolio-assets'
import { isPositiveRaw } from '@/core/transactions/confidential-funding-binding'
import { getSlippageLimitBps } from '@/core/swap/slippage'
import { isAddress } from 'viem'
import { isValidExternalRecipient } from './recipient'
import { type EvmFeeSelection, parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID } from '@/services/clients/near-intents/confidential/near-quote'
import type { Network } from '@/types'
import { NOIR_SEND_REFERRAL, NOIR_SWAP_REFERRAL, type NoirIntentsReferral } from '@/config/intents'
import {
  type ConfidentialFundingPurpose,
  fingerprintDirectConfidentialApproval,
  type ConfidentialFundingPlan,
  type ConfidentialQuote
} from './model'
import type { NetworkFeeTier } from '@/core/transactions/domain'
import { readConfidentialQuoteAppFees } from '@/services/clients/near-intents/confidential/funding-api'

interface ConfidentialFundingRouteInput {
  readonly source: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
    amountRaw: string
  }>
  readonly destination: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
  }>
  readonly slippageBps: number
  readonly feeTier?: NetworkFeeTier
  readonly feeSelection?: EvmFeeSelection
  readonly stationPaysGas?: boolean
  readonly allowInactiveSender?: boolean
  readonly gasStationBuffer?: boolean
  readonly dedupKey?: string
  readonly externalRecipient?: string
  readonly confidentialRecipient?: string
  readonly purpose?: ConfidentialFundingPurpose
  /** Shield send only. Cover uses EXACT_OUTPUT; fee deducted uses EXACT_INPUT. */
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  /** Reuse the Activity plan created when Gas Station funding started. */
  readonly reservedPlanId?: string
}

export type PrepareConfidentialFundingInput = ConfidentialFundingRouteInput &
  (
    | Readonly<{
        network: Network
        keyDomainId: string
        accountId: string
        operation: 'deposit' | 'withdraw' | 'swap' | 'confidential-transfer'
        sourceDomain: 'public' | 'private' | 'shield'
        destinationDomain: 'public' | 'private' | 'shield'
      }>
    | Readonly<{
        network: Network
        keyDomainId: string
        accountId: string
        operation: 'cluster'
        sourceDomain: 'public' | 'private' | 'shield'
        destinationDomain: 'public' | 'private'
      }>
    | Readonly<{
        operation?: never
        network?: never
        keyDomainId?: never
        accountId?: never
        sourceDomain?: never
        destinationDomain?: never
      }>
  )

export function withdrawalReferral(
  input: Pick<ConfidentialFundingPlan, 'operation' | 'purpose'>
): NoirIntentsReferral {
  return input.operation === 'swap' || input.purpose === 'native-zec-swap'
    ? NOIR_SWAP_REFERRAL
    : NOIR_SEND_REFERRAL
}

export function directConfidentialRecipientType(
  operation: string | undefined
): 'CONFIDENTIAL_INTENTS' | 'DESTINATION_CHAIN' {
  return operation === 'swap' || operation === 'confidential-transfer'
    ? 'CONFIDENTIAL_INTENTS'
    : 'DESTINATION_CHAIN'
}

export function keepsFrozenConfidentialQuote(plan: {
  readonly operation?: string
  readonly purpose?: string
  readonly swapQuote?: ConfidentialQuote
}): boolean {
  return (
    plan.operation === 'swap' ||
    plan.operation === 'confidential-transfer' ||
    plan.purpose === 'native-zec-swap' ||
    (plan.operation === 'withdraw' && plan.swapQuote !== undefined)
  )
}

export async function directSpendFeesMatch(
  plan: ConfidentialFundingPlan,
  quote: ConfidentialQuote
): Promise<boolean> {
  const fees = readConfidentialQuoteAppFees(quote)
  if (
    keepsFrozenConfidentialQuote(plan) &&
    (await fingerprintDirectConfidentialApproval(readConfidentialQuoteAppFees(plan.swapQuote))) !==
      (await fingerprintDirectConfidentialApproval(fees))
  ) {
    return false
  }
  return (
    plan.operation !== 'withdraw' ||
    !plan.reviewedAppFeesFingerprint ||
    plan.reviewedAppFeesFingerprint === (await fingerprintDirectConfidentialApproval([fees]))
  )
}

export function spendsShieldBalance(input: {
  operation?: string
  sourceDomain?: string
  destinationDomain?: string
}): boolean {
  return (
    (input.operation === 'swap' &&
      input.sourceDomain === 'shield' &&
      input.destinationDomain === 'shield') ||
    (input.operation === 'withdraw' && input.sourceDomain === 'shield')
  )
}

export function isBoundedLabel(value: string, maximumLength = 64): boolean {
  return (
    value.length > 0 &&
    value.length <= maximumLength &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  )
}

export function nearCatalogProtocolMapped(assetId: string, protocolAssetId: string): boolean {
  return (
    readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG) &&
    protocolAssetId !== NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID &&
    nearOperationWalletAssetId(protocolAssetId) === assetId
  )
}

function nearConfidentialProtocolAccepted(
  assetId: string,
  protocolAssetId: string,
  operation?: string
): boolean {
  if (protocolAssetId === NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID) {
    // Native NEAR and wNEAR share nep141:wrap.near. wNEAR can fund a cluster move or a Shield deposit.
    return (
      nearConfidentialPortfolioAssetId(protocolAssetId) === assetId ||
      ((operation === 'cluster' || operation === 'deposit') &&
        isNearWrappedProtocolAsset(assetId, protocolAssetId))
    )
  }
  return nearCatalogProtocolMapped(assetId, protocolAssetId)
}

export function confidentialSigningChainId(
  sourceChainId: string,
  destinationChainId: string,
  network?: Network
): ChainId {
  const destination = parseChainId(destinationChainId)
  if (destination.namespace === 'eip155') return destination.id
  const source = parseChainId(sourceChainId)
  if (source.namespace === 'eip155') return source.id
  if (destination.namespace === 'near') return destination.id
  if (source.namespace === 'near') return source.id
  if (!network) throw new Error('Confidential funding requires an EVM signing chain')
  return parseChainId(getEvmNetworkConfig(network).chainId).id
}

export function confidentialSignerFamily(chainId: string | undefined): 'evm' | 'near' {
  if (!chainId) return 'evm'
  try {
    return parseChainId(chainId).namespace === 'near' ? 'near' : 'evm'
  } catch {
    return 'evm'
  }
}

export function confidentialIntentStandard(chainId: string | undefined): 'erc191' | 'nep413' {
  return confidentialSignerFamily(chainId) === 'near' ? 'nep413' : 'erc191'
}

export type ParsedConfidentialFundingInput = PrepareConfidentialFundingInput & {
  readonly source: PrepareConfidentialFundingInput['source'] & {
    readonly chainId: ChainId
  }
  readonly destination: PrepareConfidentialFundingInput['destination'] & {
    readonly chainId: ChainId
  }
}

export function parseConfidentialFundingRoute(
  value: PrepareConfidentialFundingInput,
  {
    network,
    assets,
    hasProtocolMapping,
    hasCurrentAssets
  }: {
    network: Network
    assets: AssetRegistry
    hasProtocolMapping: (assetId: string, protocolAssetId: string, operation?: string) => boolean
    hasCurrentAssets: (value: PrepareConfidentialFundingInput) => boolean
  }
): ParsedConfidentialFundingInput {
  const sourceChain = parseChainId(value.source.chainId)
  const destinationChain = parseChainId(value.destination.chainId)
  const zcashChainId = getZcashChainId(network)
  const shieldSpend =
    value.sourceDomain === 'shield' &&
    (value.operation === 'withdraw' ||
      value.operation === 'swap' ||
      value.operation === 'confidential-transfer')
  const sourceIsEvm = sourceChain.namespace === 'eip155'
  const destinationIsEvm = destinationChain.namespace === 'eip155'
  const sourceIsNear = sourceChain.id === 'near:mainnet'
  const destinationIsNear = destinationChain.id === 'near:mainnet'
  const nearRoute =
    value.operation !== undefined &&
    value.operation !== 'cluster' &&
    (sourceIsNear || destinationIsNear)
  // Cluster stays off nearRoute so deposit, withdraw, and swap rules do not change.
  const clusterEvm =
    value.operation === 'cluster' &&
    sourceChain.namespace === 'eip155' &&
    destinationChain.namespace === 'eip155'
  const clusterNear = value.operation === 'cluster' && sourceIsNear && destinationIsNear
  // Shield pays Solana task legs only as a withdrawal to an explicit recipient: Solana has no
  // account-wide execution address that Shield could fund by default.
  const solanaWithdraw =
    shieldSpend &&
    value.operation === 'withdraw' &&
    value.destinationDomain === 'public' &&
    value.externalRecipient !== undefined &&
    destinationChain.namespace === 'solana'
  const sourceAllowed =
    sourceIsEvm ||
    (nearRoute && sourceIsNear) ||
    clusterNear ||
    (shieldSpend && sourceChain.id === zcashChainId) ||
    (solanaWithdraw && sourceChain.namespace === 'solana')
  const destinationAllowed =
    destinationIsEvm ||
    (nearRoute && destinationIsNear) ||
    clusterNear ||
    (shieldSpend &&
      value.operation === 'withdraw' &&
      value.destinationDomain === 'public' &&
      destinationChain.id === zcashChainId) ||
    ((value.operation === 'swap' || value.operation === 'confidential-transfer') &&
      value.destinationDomain === 'shield' &&
      destinationChain.id === zcashChainId) ||
    solanaWithdraw
  if (
    !sourceAllowed ||
    !destinationAllowed ||
    (!sourceIsEvm &&
      !destinationIsEvm &&
      !nearRoute &&
      !clusterNear &&
      !(shieldSpend && destinationChain.id === zcashChainId) &&
      !solanaWithdraw)
  ) {
    throw new Error('Confidential funding requires an EVM signing chain')
  }
  if (
    value.operation !== undefined &&
    (!['deposit', 'withdraw', 'cluster', 'swap', 'confidential-transfer'].includes(
      value.operation
    ) ||
      (value.operation === 'deposit' &&
        (!['public', 'private'].includes(value.sourceDomain ?? '') ||
          value.destinationDomain !== 'shield' ||
          value.source.protocolAssetId !== value.destination.protocolAssetId)) ||
      (value.operation === 'withdraw' &&
        (value.sourceDomain !== 'shield' ||
          !['public', 'private'].includes(value.destinationDomain ?? '') ||
          (value.externalRecipient !== undefined && value.destinationDomain !== 'public'))) ||
      (value.operation === 'swap' &&
        (value.sourceDomain !== 'shield' ||
          value.destinationDomain !== 'shield' ||
          value.source.protocolAssetId === value.destination.protocolAssetId ||
          value.externalRecipient !== undefined)) ||
      (value.operation === 'confidential-transfer' &&
        (value.sourceDomain !== 'shield' ||
          value.destinationDomain !== 'shield' ||
          value.externalRecipient !== undefined ||
          value.purpose !== undefined ||
          typeof value.confidentialRecipient !== 'string' ||
          !isAddress(value.confidentialRecipient) ||
          /^0x0{40}$/i.test(value.confidentialRecipient))) ||
      (value.confidentialRecipient !== undefined && value.operation !== 'confidential-transfer') ||
      (value.operation === 'cluster' &&
        (!(clusterEvm || clusterNear) ||
          !['public', 'private', 'shield'].includes(value.sourceDomain ?? '') ||
          !['public', 'private'].includes(value.destinationDomain ?? '') ||
          value.sourceDomain === value.destinationDomain ||
          sourceChain.id !== destinationChain.id ||
          value.source.assetId !== value.destination.assetId ||
          value.source.protocolAssetId !== value.destination.protocolAssetId)) ||
      (value.network !== 'mainnet' && value.network !== 'testnet') ||
      !isBoundedLabel(value.keyDomainId ?? '', 512) ||
      !isBoundedLabel(value.accountId ?? '', 512))
  )
    throw new Error('Confidential funding route is invalid')
  if (
    parseAssetId(value.source.assetId).chainId !== sourceChain.id ||
    parseAssetId(value.destination.assetId).chainId !== destinationChain.id ||
    !assets.get(value.source.assetId) ||
    !assets.get(value.destination.assetId) ||
    !hasProtocolMapping(value.source.assetId, value.source.protocolAssetId, value.operation) ||
    !hasProtocolMapping(
      value.destination.assetId,
      value.destination.protocolAssetId,
      value.operation
    ) ||
    !isPositiveRaw(value.source.amountRaw) ||
    !value.source.protocolAssetId ||
    !value.destination.protocolAssetId ||
    !isBoundedLabel(value.source.chainName) ||
    !isBoundedLabel(value.destination.chainName) ||
    !Number.isSafeInteger(value.slippageBps) ||
    value.slippageBps < 0 ||
    value.slippageBps > getSlippageLimitBps('shield') ||
    (value.feeTier !== undefined && !['low', 'standard', 'fast'].includes(value.feeTier)) ||
    (value.feeSelection !== undefined &&
      (value.feeTier !== undefined || value.sourceDomain === 'shield' || !sourceIsEvm)) ||
    (value.stationPaysGas !== undefined && typeof value.stationPaysGas !== 'boolean') ||
    (value.allowInactiveSender !== undefined && typeof value.allowInactiveSender !== 'boolean') ||
    (value.gasStationBuffer !== undefined && typeof value.gasStationBuffer !== 'boolean') ||
    (value.dedupKey !== undefined && !isBoundedLabel(value.dedupKey, 160)) ||
    (value.swapType !== undefined &&
      (value.operation !== 'withdraw' ||
        value.sourceDomain !== 'shield' ||
        value.destinationDomain !== 'public' ||
        (value.swapType !== 'EXACT_INPUT' && value.swapType !== 'EXACT_OUTPUT'))) ||
    (value.externalRecipient !== undefined &&
      (value.operation !== 'withdraw' ||
        !isValidExternalRecipient(
          value.externalRecipient,
          destinationChain.id,
          value.network,
          value.purpose
        ))) ||
    (sourceIsNear &&
      !nearConfidentialProtocolAccepted(
        value.source.assetId,
        value.source.protocolAssetId,
        value.operation
      )) ||
    (destinationIsNear &&
      !nearConfidentialProtocolAccepted(
        value.destination.assetId,
        value.destination.protocolAssetId,
        value.operation
      ))
  ) {
    throw new Error('Confidential funding request is invalid')
  }
  if (!hasCurrentAssets(value)) throw new Error('Confidential funding asset catalog changed')
  return Object.freeze({
    ...(value.operation === undefined
      ? {}
      : {
          network: value.network,
          keyDomainId: value.keyDomainId,
          accountId: value.accountId,
          operation: value.operation,
          sourceDomain: value.sourceDomain,
          destinationDomain: value.destinationDomain
        }),
    source: Object.freeze({
      chainId: sourceChain.id,
      chainName: value.source.chainName,
      assetId: value.source.assetId,
      protocolAssetId: value.source.protocolAssetId,
      amountRaw: value.source.amountRaw
    }),
    destination: Object.freeze({
      chainId: destinationChain.id,
      chainName: value.destination.chainName,
      assetId: value.destination.assetId,
      protocolAssetId: value.destination.protocolAssetId
    }),
    slippageBps: value.slippageBps,
    ...(value.externalRecipient ? { externalRecipient: value.externalRecipient } : {}),
    ...(value.confidentialRecipient ? { confidentialRecipient: value.confidentialRecipient } : {}),
    ...(value.purpose ? { purpose: value.purpose } : {}),
    ...(value.feeTier ? { feeTier: value.feeTier } : {}),
    ...(value.feeSelection ? { feeSelection: parseEvmFeeSelection(value.feeSelection) } : {}),
    ...(value.stationPaysGas === true ? { stationPaysGas: true } : {}),
    ...(value.allowInactiveSender === true && sourceChain.namespace === 'near'
      ? { allowInactiveSender: true }
      : {}),
    ...(value.gasStationBuffer === true ? { gasStationBuffer: true } : {}),
    ...(value.dedupKey ? { dedupKey: value.dedupKey } : {}),
    ...(value.swapType ? { swapType: value.swapType } : {}),
    ...(typeof value.reservedPlanId === 'string' &&
    /^[a-zA-Z0-9:_-]{1,160}$/.test(value.reservedPlanId)
      ? { reservedPlanId: value.reservedPlanId }
      : {})
  }) as ParsedConfidentialFundingInput
}
