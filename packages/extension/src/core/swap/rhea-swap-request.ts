import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { nearOperationProtocolAssetId } from '@/core/chains/near/near-portfolio-assets'
import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { findBuiltinEvmNetworkConfig, getSolanaNetworkConfig } from '@/config/networks'
import { isPlainRecord as isRecord } from '@/lib/record'
import type { RheaSwapQuoteMode } from './rhea-quote-view'
import { MAX_SWAP_SLIPPAGE_BPS } from './slippage'

export const RHEA_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

export const RHEA_RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/

export type ChainRef = `${number}` | 'solana' | 'aptos' | 'near' | 'tron' | 'btc' | 'zcash' | 'sui'

const EVM_CONTRACT_ID = /^0x[0-9a-fA-F]{40}$/

export function normalizeRheaSwapNearTokenAssetId(
  assetId: string,
  chain: ChainRef,
  contractId: string | null
): string {
  if (
    chain !== 'near' ||
    !contractId ||
    EVM_CONTRACT_ID.test(contractId) ||
    EVM_CONTRACT_ID.test(assetId)
  ) {
    return assetId
  }
  return nearOperationProtocolAssetId({ contractId, catalogProtocolAssetId: assetId }) ?? assetId
}

export interface RheaSwapToken extends SwapToken {
  readonly rheaChainId: ChainRef
  readonly tokenListChainId: number
  readonly rheaAddress: string
  readonly isNative: boolean
  readonly sources: readonly string[]
  readonly isDisplaySeed?: true
}

export interface AssetRef {
  chain: ChainRef
  address: string
  symbol?: string
  decimals?: number
  isNative?: boolean
}

export interface RheaSwapChainDescriptor {
  readonly apiChainId: ChainRef
  readonly tokenListChainId: number
  readonly blockchain: string
  readonly displayName: string
  readonly walletFamily?: AdapterFamily
}

export const RHEA_SWAP_CHAIN_CATALOG: readonly RheaSwapChainDescriptor[] = Object.freeze([
  {
    apiChainId: '1',
    tokenListChainId: 1,
    blockchain: 'eth',
    displayName: 'Ethereum',
    walletFamily: 'evm'
  },
  {
    apiChainId: '10',
    tokenListChainId: 10,
    blockchain: 'op',
    displayName: 'Optimism',
    walletFamily: 'evm'
  },
  {
    apiChainId: '43114',
    tokenListChainId: 43114,
    blockchain: 'avax',
    displayName: 'Avalanche',
    walletFamily: 'evm'
  },
  {
    apiChainId: '4663',
    tokenListChainId: 4663,
    blockchain: 'robinhood',
    displayName: 'Robinhood Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '999',
    tokenListChainId: 999,
    blockchain: 'hyperevm',
    displayName: 'HyperEVM',
    walletFamily: 'evm'
  },
  { apiChainId: '747474', tokenListChainId: 747474, blockchain: 'katana', displayName: 'Katana' },
  { apiChainId: '146', tokenListChainId: 146, blockchain: 'sonic', displayName: 'Sonic' },
  { apiChainId: '130', tokenListChainId: 130, blockchain: 'unichain', displayName: 'Unichain' },
  { apiChainId: '1672', tokenListChainId: 1672, blockchain: 'pharos', displayName: 'Pharos' },
  { apiChainId: '4217', tokenListChainId: 4217, blockchain: 'tempo', displayName: 'Tempo' },
  {
    apiChainId: '56',
    tokenListChainId: 56,
    blockchain: 'bsc',
    displayName: 'BNB Smart Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '100',
    tokenListChainId: 100,
    blockchain: 'gnosis',
    displayName: 'Gnosis Chain',
    walletFamily: 'evm'
  },
  {
    apiChainId: '137',
    tokenListChainId: 137,
    blockchain: 'pol',
    displayName: 'Polygon',
    walletFamily: 'evm'
  },
  {
    apiChainId: '143',
    tokenListChainId: 143,
    blockchain: 'monad',
    displayName: 'Monad',
    walletFamily: 'evm'
  },
  {
    apiChainId: '196',
    tokenListChainId: 196,
    blockchain: 'xlayer',
    displayName: 'X Layer',
    walletFamily: 'evm'
  },
  {
    apiChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base',
    displayName: 'Base',
    walletFamily: 'evm'
  },
  {
    apiChainId: '9745',
    tokenListChainId: 9745,
    blockchain: 'plasma',
    displayName: 'Plasma',
    walletFamily: 'evm'
  },
  {
    apiChainId: '42161',
    tokenListChainId: 42161,
    blockchain: 'arb',
    displayName: 'Arbitrum One',
    walletFamily: 'evm'
  },
  {
    apiChainId: '80094',
    tokenListChainId: 80094,
    blockchain: 'bera',
    displayName: 'Berachain',
    walletFamily: 'evm'
  },
  { apiChainId: 'tron', tokenListChainId: 195, blockchain: 'tron', displayName: 'Tron' },
  {
    apiChainId: 'solana',
    tokenListChainId: 501,
    blockchain: 'sol',
    displayName: 'Solana',
    walletFamily: 'solana'
  },
  { apiChainId: 'sui', tokenListChainId: 784, blockchain: 'sui', displayName: 'Sui' },
  {
    apiChainId: 'near',
    tokenListChainId: 900001,
    blockchain: 'near',
    displayName: 'NEAR',
    walletFamily: 'near'
  },
  {
    apiChainId: 'btc',
    tokenListChainId: 900002,
    blockchain: 'btc',
    displayName: 'Bitcoin',
    walletFamily: 'bitcoin'
  },
  {
    apiChainId: 'zcash',
    tokenListChainId: 900010,
    blockchain: 'zec',
    displayName: 'Zcash',
    walletFamily: 'zcash'
  },
  { apiChainId: 'aptos', tokenListChainId: 900012, blockchain: 'aptos', displayName: 'Aptos' }
])

export interface RheaSwapQuoteRequest {
  readonly fromChain: ChainRef
  readonly toChain: ChainRef
  readonly tokenIn: AssetRef
  readonly tokenOut: AssetRef
  readonly amountIn: string
  readonly slippageBps: number
  readonly sender: string
  readonly recipient: string
  readonly quoteMode?: RheaSwapQuoteMode
  readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT'
  readonly confidentiality?: 'basic'
}

export type OmniSetupFeeToken = 'USDC' | 'USDT' | 'USDT0'

export type OmniAccountAction =
  | { kind: 'check' }
  | { kind: 'create'; chainId: string; token: OmniSetupFeeToken; maxAmount: string }
  | { kind: 'upgrade'; maxAmount: string }

export function assertRheaSwapFields(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  label: string
): void {
  const allowed = new Set([...required, ...optional])
  if (
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some(key => !allowed.has(key))
  ) {
    throw new Error(`${label} has invalid fields`)
  }
}

export function readRheaSwapString(value: unknown, label: string, maximum = 512): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    RHEA_CONTROL_CHARACTERS.test(value)
  ) {
    throw new Error(`${label} must be a bounded non-empty string`)
  }
  return value
}

export function readRheaSwapChainRef(value: unknown, label: string): ChainRef {
  const chainId = readRheaSwapString(value, label, 32) as ChainRef
  if (!RHEA_SWAP_CHAIN_CATALOG.some(chain => chain.apiChainId === chainId)) {
    throw new Error(`${label} is unsupported`)
  }
  return chainId
}

function readAssetRef(value: unknown, expectedChain: ChainRef, label: string): AssetRef {
  if (!isRecord(value)) throw new Error(`${label} must be an object`)
  assertRheaSwapFields(value, ['chain', 'address'], ['symbol', 'decimals', 'isNative'], label)
  const chain = readRheaSwapChainRef(value.chain, `${label}.chain`)
  if (chain !== expectedChain) throw new Error(`${label} chain mismatch`)
  const decimals = value.decimals
  if (
    decimals !== undefined &&
    (typeof decimals !== 'number' ||
      !Number.isSafeInteger(decimals) ||
      decimals < 0 ||
      decimals > 255)
  ) {
    throw new Error(`${label}.decimals is invalid`)
  }
  if (value.isNative !== undefined && typeof value.isNative !== 'boolean') {
    throw new Error(`${label}.isNative is invalid`)
  }
  return Object.freeze({
    chain,
    address: readRheaSwapString(value.address, `${label}.address`),
    ...(value.symbol === undefined
      ? {}
      : { symbol: readRheaSwapString(value.symbol, `${label}.symbol`, 64) }),
    ...(decimals === undefined ? {} : { decimals: decimals as number }),
    ...(value.isNative === undefined ? {} : { isNative: value.isNative })
  })
}

export function parseRheaSwapQuoteRequest(value: unknown): RheaSwapQuoteRequest {
  if (!isRecord(value)) throw new Error('RHEA Swap quote request must be an object')
  assertRheaSwapFields(
    value,
    [
      'fromChain',
      'toChain',
      'tokenIn',
      'tokenOut',
      'amountIn',
      'slippageBps',
      'sender',
      'recipient'
    ],
    ['confidentiality', 'quoteMode', 'swapType'],
    'RHEA Swap quote request'
  )
  const fromChain = readRheaSwapChainRef(value.fromChain, 'RHEA Swap source chain')
  const toChain = readRheaSwapChainRef(value.toChain, 'RHEA Swap destination chain')
  if (typeof value.amountIn !== 'string' || !/^[1-9][0-9]{0,77}$/.test(value.amountIn)) {
    throw new Error('RHEA Swap amount must be a positive base-unit integer')
  }
  if (
    !Number.isSafeInteger(value.slippageBps) ||
    (value.slippageBps as number) < 0 ||
    (value.slippageBps as number) > MAX_SWAP_SLIPPAGE_BPS
  ) {
    throw new Error('RHEA Swap slippage is invalid')
  }
  if (value.confidentiality !== undefined && value.confidentiality !== 'basic') {
    throw new Error('RHEA Swap confidentiality is invalid')
  }
  if (
    value.swapType !== undefined &&
    value.swapType !== 'EXACT_INPUT' &&
    value.swapType !== 'EXACT_OUTPUT'
  ) {
    throw new Error('RHEA Swap quote type is invalid')
  }
  if (
    value.quoteMode !== undefined &&
    value.quoteMode !== 'fast' &&
    value.quoteMode !== 'best-price'
  ) {
    throw new Error('RHEA Swap quote mode is invalid')
  }
  return Object.freeze({
    fromChain,
    toChain,
    tokenIn: readAssetRef(value.tokenIn, fromChain, 'RHEA Swap source asset'),
    tokenOut: readAssetRef(value.tokenOut, toChain, 'RHEA Swap destination asset'),
    amountIn: value.amountIn,
    slippageBps: value.slippageBps as number,
    sender: readRheaSwapString(value.sender, 'RHEA Swap sender'),
    recipient: readRheaSwapString(value.recipient, 'RHEA Swap recipient'),
    ...(value.quoteMode === undefined ? {} : { quoteMode: value.quoteMode as RheaSwapQuoteMode }),
    ...(value.swapType === 'EXACT_INPUT' || value.swapType === 'EXACT_OUTPUT'
      ? { swapType: value.swapType }
      : {}),
    ...(value.confidentiality === undefined ? {} : { confidentiality: 'basic' as const })
  })
}

export function readRheaSwapRawAmount(value: unknown, label: string): string {
  if (typeof value !== 'string' || !RHEA_RAW_AMOUNT_PATTERN.test(value)) {
    throw new Error(`${label} must be a base-unit integer`)
  }
  return value
}

export function readOmniSetupFeeAsset(value: Record<string, unknown>): {
  chainId: string
  token: OmniSetupFeeToken
} {
  const chainId = readRheaSwapString(value.chainId, 'MCA payment chain', 64)
  if (
    chainId !== getSolanaNetworkConfig('mainnet').chainId &&
    !findBuiltinEvmNetworkConfig('mainnet', chainId)
  ) {
    throw new Error('Invalid setup fee chain')
  }
  const { token } = value
  if (token !== 'USDC' && token !== 'USDT' && token !== 'USDT0')
    throw new Error('Invalid setup fee token')
  return { chainId, token }
}

export function parseOmniAccountAction(value: unknown): OmniAccountAction {
  if (!isRecord(value)) throw new Error('Invalid Omni Trade action')
  const { kind } = value
  if (kind === 'check') {
    assertRheaSwapFields(value, ['kind'], [], 'Omni Trade check')
    return { kind }
  }
  if (kind === 'create' || kind === 'upgrade') {
    assertRheaSwapFields(
      value,
      kind === 'create' ? ['kind', 'chainId', 'token', 'maxAmount'] : ['kind', 'maxAmount'],
      [],
      'Omni Trade confirmation'
    )
    const maxAmount = readRheaSwapRawAmount(value.maxAmount, 'Maximum fee')
    return kind === 'create'
      ? { kind, ...readOmniSetupFeeAsset(value), maxAmount }
      : { kind, maxAmount }
  }
  throw new Error('Invalid Omni Trade action')
}
