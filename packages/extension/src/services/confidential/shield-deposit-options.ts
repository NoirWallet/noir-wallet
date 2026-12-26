import { getSolanaNetworkConfig } from '@/config/networks'
import { english, type Translator } from '@/i18n/translator'
import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import { resolveShieldSolanaAsset } from '@/services/tokens/intents-wallet-assets'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  createBuildAddressGatedChainRegistry,
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions,
  getZcashChainId,
  type ChainDefinition
} from '@/core/chains/registry'
import { getAssetProtocolSourceMappings } from '@/core/prices/asset-market-mappings'
import {
  isDeprecatedIntentsToken,
  resolveIntentsEvmChainId
} from '@/services/tokens/intents-evm-assets'
import type { SwapToken } from '@/services/swap/intents/intents-api'
import { resolveManagedIntentsCatalogAsset } from '@/services/tokens/intents-asset-manager-client'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import {
  NEAR_CONFIDENTIAL_CHAIN_ASSET_ID,
  NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID
} from '@/services/confidential/confidential-near-quote'
import { parseNearOriginRefundAccount } from '@/core/chains/near'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { formatBaseUnitDecimalAmount, formatDecimalAmount } from '@/lib/number-format'
import Big from '@/lib/big'
import { isAddress, zeroAddress } from 'viem'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { ExternalShieldDeposit } from './confidential-funding-client'
import {
  hasExternalShieldDepositFunding,
  isExternalShieldDepositExpired
} from '@/services/confidential/confidential-external-deposit'

const bundledAssetMappings = getAssetProtocolSourceMappings(
  'mainnet',
  createAssetRegistry(
    createInitialProductChainRegistry('mainnet'),
    getBundledInitialProductAssetDefinitions('mainnet')
  )
)

export function depositSourceAssetId(token: SwapToken, network: ChainDefinition): string | null {
  if (depositTokenChainId(token) !== network.id) return null
  if (
    readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG) &&
    network.id === 'near:mainnet' &&
    token.assetId === NEAR_CONFIDENTIAL_PROTOCOL_ASSET_ID &&
    token.decimals === 24
  ) {
    return NEAR_CONFIDENTIAL_CHAIN_ASSET_ID
  }
  if (network.family === 'solana')
    return resolveShieldSolanaAsset(token, 'mainnet')?.assetId ?? null
  const bundled = bundledAssetMappings.find(
    mapping =>
      mapping.protocolAssetId === token.assetId && mapping.assetId.startsWith(`${network.id}/`)
  )
  if (bundled) return bundled.assetId
  const managed = resolveManagedIntentsCatalogAsset([token], token.assetId)
  return managed?.chainId === network.id ? managed.assetId : null
}

export function depositTokenChainId(token: SwapToken): string | null {
  const blockchain = token.blockchain.trim().toLowerCase()
  if (blockchain === 'zec' || blockchain === 'zcash') return getZcashChainId('mainnet')
  if (blockchain === 'near') return DEFAULT_NETWORK === 'mainnet' ? 'near:mainnet' : null
  if (blockchain === 'sol') return getSolanaNetworkConfig('mainnet').chainId
  return resolveIntentsEvmChainId(
    blockchain,
    resolveEvmNetworkCatalog('mainnet', getActiveChainEndpointSettings())
  )
}

export function depositSourceNetworks(): readonly ChainDefinition[] {
  if (DEFAULT_NETWORK !== 'mainnet') return []
  const custom = resolveEvmNetworkCatalog('mainnet', getActiveChainEndpointSettings()).filter(
    network => network.source === 'custom'
  )
  // The build-gated registry lists Solana only in builds with chain.solana.
  return createBuildAddressGatedChainRegistry(createInitialProductChainRegistry('mainnet', custom))
    .list()
    .filter(
      chain =>
        chain.family === 'evm' ||
        chain.family === 'zcash' ||
        chain.family === 'near' ||
        chain.family === 'solana'
    )
}

export function availableDepositTokens(
  tokens: readonly SwapToken[],
  networks: readonly ChainDefinition[]
): readonly SwapToken[] {
  return tokens.filter(token => {
    if (isDeprecatedIntentsToken(token)) return false
    const chainId = depositTokenChainId(token)
    const network = networks.find(candidate => candidate.id === chainId)
    return network !== undefined && depositSourceAssetId(token, network) !== null
  })
}

interface DepositTokenChoice {
  readonly id: string
  readonly token: SwapToken
  readonly assetIds: readonly string[]
  readonly distinguish: boolean
}

export function listDepositTokenChoices(
  tokens: readonly SwapToken[]
): readonly DepositTokenChoice[] {
  const groups = new Map<string, SwapToken[]>()
  for (const token of tokens) {
    const symbol = token.symbol.trim().toLowerCase()
    const group = groups.get(symbol)
    if (group) group.push(token)
    else groups.set(symbol, [token])
  }
  return [...groups].flatMap<DepositTokenChoice>(([symbol, group]) => {
    const chainIds = group.map(depositTokenChainId)
    if (new Set(chainIds).size === group.length) {
      return [
        {
          id: `symbol:${symbol}`,
          token: group[0]!,
          assetIds: group.map(token => token.assetId),
          distinguish: false
        }
      ]
    }
    return group.map(token => ({
      id: `asset:${token.assetId}`,
      token,
      assetIds: [token.assetId],
      distinguish: true
    }))
  })
}

export function depositTokenForNetwork(
  tokens: readonly SwapToken[],
  selectionId: string | null,
  network: ChainDefinition | null
): SwapToken | null {
  if (!selectionId || !network) return null
  const matches = tokens.filter(
    token =>
      depositTokenChainId(token) === network.id &&
      (selectionId.startsWith('asset:')
        ? token.assetId === selectionId.slice(6)
        : selectionId.startsWith('symbol:') &&
          token.symbol.trim().toLowerCase() === selectionId.slice(7))
  )
  return matches.length === 1 ? matches[0]! : null
}

export function defaultDepositRefundAddress(
  network: ChainDefinition | null,
  accountNetworks: readonly AccountNetworkView[]
): string {
  if (!network) return ''
  const accountNetwork = accountNetworks.find(item => item.chain.id === network.id)
  if (!accountNetwork) return ''
  const transparent = accountNetwork.addresses.find(address => address.privacy === 'transparent')
  if (network.family === 'near') {
    const value =
      accountNetwork.addresses.find(address => address.preferredForReceive)?.value ??
      transparent?.value
    try {
      return value ? parseNearOriginRefundAccount(value) : ''
    } catch {
      return ''
    }
  }
  if (network.family === 'evm' && accountNetwork.privateExecutionAddress) {
    const address = accountNetwork.privateExecutionAddress
    return depositRefundAddressError(address, network) ? '' : address
  }
  return transparent?.value ?? ''
}

export function depositRefundAddressError(
  address: string,
  network: ChainDefinition | null
): string | null {
  if (!network) return 'Select a network'
  const value = address.trim()
  if (!value) return 'Enter a refund address'
  if (network.family === 'near') {
    try {
      parseNearOriginRefundAccount(value)
      return null
    } catch {
      return 'Enter a NEAR account'
    }
  }
  if (network.family === 'evm') {
    return isAddress(value) && value.toLowerCase() !== zeroAddress
      ? null
      : 'Enter a valid EVM address'
  }
  if (network.family === 'zcash') {
    try {
      return parseZcashAddress(value, DEFAULT_NETWORK).scheme.startsWith('zcash-transparent-')
        ? null
        : 'Enter a transparent Zcash address'
    } catch {
      return 'Enter a valid transparent Zcash address'
    }
  }
  if (network.family === 'solana') {
    try {
      parseSolanaPublicKey(value)
      return null
    } catch {
      return 'Enter a valid Solana address'
    }
  }
  return 'Select a supported network'
}

export function formatDepositAmount(raw: string, decimals: number | undefined): string | null {
  if (decimals === undefined) return null
  try {
    return formatBaseUnitDecimalAmount(raw, decimals)
  } catch {
    return null
  }
}

export function formatMinimumDepositPaymentAmount(
  raw: string,
  decimals: number | undefined
): string | null {
  if (decimals === undefined) return null
  const exact = formatDepositAmount(raw, decimals)
  if (exact === null) return null
  const amount = new Big(exact)
  return formatDecimalAmount(exact, {
    maximumFractionDigits: Math.min(decimals, Math.max(2, 2 - amount.e)),
    roundingMode: Big.roundUp,
    displayMinimum: false
  })
}

function positiveCatalogPrice(priceUsd: string | undefined): Big | null {
  if (!priceUsd) return null
  try {
    const price = new Big(priceUsd)
    return price.gt(0) ? price : null
  } catch {
    return null
  }
}

function formatRoundedUpDepositUsd(value: Big): string {
  const [whole, fraction] = value.round(2, Big.roundUp).toFixed(2).split('.')
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`
}

export function formatShieldReceiveMinimumDeposit(
  record: ExternalShieldDeposit,
  priceUsd: string | undefined,
  symbol: string,
  t: Translator = english
): string {
  const minimumRaw = record.minimumInputRaw ?? record.amountRaw
  const amount = formatDepositAmount(minimumRaw, record.sourceDecimals)
  const price = positiveCatalogPrice(priceUsd)
  const value = amount !== null && price ? price.times(amount) : null
  if (value?.lte(1)) return t('portfolio.minimumDeposit')
  const tokenAmount = formatMinimumDepositPaymentAmount(minimumRaw, record.sourceDecimals)
  if (!tokenAmount) return t('portfolio.minimumDeposit')
  return t('portfolio.minimumOnNetwork', {
    usd: value ? formatRoundedUpDepositUsd(value) : '$1',
    amount: tokenAmount,
    symbol
  })
}

export function hasDepositSettlementShortfall(record: ExternalShieldDeposit): boolean {
  return (
    record.phase === 'ready' &&
    record.settledOutputRaw !== undefined &&
    BigInt(record.settledOutputRaw) < BigInt(record.minimumOutputRaw)
  )
}

export function depositStatusLabel(
  record: ExternalShieldDeposit,
  now: number,
  t: Translator = english
): string {
  if (record.phase === 'awaiting-payment' && depositRemainingRaw(record) === '0') {
    return t('portfolio.awaitingConfirmation')
  }
  if (
    record.phase === 'awaiting-payment' &&
    (record.providerStatus === 'INCOMPLETE_DEPOSIT' ||
      BigInt(record.depositedAmountRaw ?? '0') > 0n)
  ) {
    return t('portfolio.partialDeposit')
  }
  if (record.phase === 'awaiting-payment' && hasExternalShieldDepositFunding(record)) {
    return t('portfolio.depositDetected')
  }
  if (record.phase === 'awaiting-payment' && isExternalShieldDepositExpired(record, now))
    return t('portfolio.quoteExpired')
  switch (record.phase) {
    case 'awaiting-payment':
      return t('portfolio.awaitingDeposit')
    case 'processing':
      return t('portfolio.processing')
    case 'ready':
      return t(
        hasDepositSettlementShortfall(record) ? 'portfolio.shortfall' : 'portfolio.receivedAmount'
      )
    case 'refunded':
      return t('activity.refunded')
    case 'failed':
      return t('activity.failed')
  }
}

function depositRemainingRaw(record: ExternalShieldDeposit): string {
  const remaining = BigInt(record.amountRaw) - BigInt(record.depositedAmountRaw ?? '0')
  return remaining > 0n ? remaining.toString() : '0'
}

export function depositPaymentProgress(
  record: ExternalShieldDeposit,
  now: number
): Readonly<{
  canPay: boolean
  hasDeposit: boolean
  remainingRaw: string
  paymentAmountRaw: string
}> {
  const hasDeposit = BigInt(record.depositedAmountRaw ?? '0') > 0n
  const remainingRaw = depositRemainingRaw(record)
  const amountUnknown = record.providerStatus === 'INCOMPLETE_DEPOSIT' && !hasDeposit
  const canPay =
    record.phase === 'awaiting-payment' &&
    !isExternalShieldDepositExpired(record, now) &&
    remainingRaw !== '0' &&
    !amountUnknown
  return Object.freeze({
    canPay,
    hasDeposit,
    remainingRaw,
    paymentAmountRaw: canPay && hasDeposit ? remainingRaw : record.amountRaw
  })
}

export function canPayShieldDeposit(record: ExternalShieldDeposit, now: number): boolean {
  return depositPaymentProgress(record, now).canPay
}
