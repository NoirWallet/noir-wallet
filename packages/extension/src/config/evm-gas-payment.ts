/**
 * Product configuration for ERC-20 gas sponsorship.
 * Protocol addresses are fixed; do not replace them with server-supplied values.
 * Lower token `priority` is preferred. Where both are offered, USDC is 0 and USDT is 1.
 */

export type EvmGasPaymentNetworkMode = 'mainnet' | 'testnet'

export interface EvmGasPaymentToken {
  readonly address: `0x${string}`
  readonly symbol: 'USDC' | 'USDT'
  readonly decimals: 6 | 18
  /** Lower values are selected first. */
  readonly priority: number
  readonly approveResetRequired: boolean
}

export interface EvmGasPaymentChain {
  readonly chainId: `eip155:${number}`
  readonly enabled: boolean
  readonly provider: 'pimlico'
  readonly tokens: readonly EvmGasPaymentToken[]
}

export const EVM_GAS_PAYMENT_PROTOCOL = {
  entryPoint: '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108',
  delegate: '0xe6Cae83BdE06E4c305530e199D7217f42808555B',
  paymaster: '0x888888888888Ec68A58AB8094Cc1AD20Ba3D2402'
} as const

function token(
  address: EvmGasPaymentToken['address'],
  symbol: EvmGasPaymentToken['symbol'],
  decimals: EvmGasPaymentToken['decimals'],
  priority: number,
  approveResetRequired = false
): EvmGasPaymentToken {
  return Object.freeze({ address, symbol, decimals, priority, approveResetRequired })
}

function chain(
  chainId: EvmGasPaymentChain['chainId'],
  enabled: boolean,
  tokens: readonly EvmGasPaymentToken[]
): EvmGasPaymentChain {
  return Object.freeze({
    chainId,
    enabled,
    provider: 'pimlico',
    tokens: Object.freeze(tokens)
  })
}

export const EVM_GAS_PAYMENT_CHAINS: {
  readonly mainnet: readonly EvmGasPaymentChain[]
  readonly testnet: readonly EvmGasPaymentChain[]
} = Object.freeze({
  mainnet: Object.freeze([
    chain('eip155:1', true, [
      token('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 6, 0),
      token('0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 6, 1, true)
    ]),
    chain('eip155:8453', true, [
      token('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 6, 0),
      token('0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 'USDT', 6, 1)
    ]),
    chain('eip155:42161', true, [
      token('0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 6, 0),
      token('0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USDT', 6, 1)
    ]),
    chain('eip155:137', true, [
      token('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 6, 0),
      token('0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'USDT', 6, 1)
    ]),
    chain('eip155:56', true, [token('0x55d398326f99059fF775485246999027B3197955', 'USDT', 18, 0)])
  ]),
  testnet: Object.freeze([
    chain('eip155:84532', true, [
      token('0x036CbD53842c5426634e7929541eC2318f3dCF7e', 'USDC', 6, 0)
    ]),
    chain('eip155:11155111', false, [
      token('0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 'USDC', 6, 0)
    ]),
    chain('eip155:421614', false, [
      token('0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', 'USDC', 6, 0)
    ]),
    chain('eip155:80002', false, [
      token('0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', 'USDC', 6, 0)
    ])
  ])
})

function findChain(
  networkMode: EvmGasPaymentNetworkMode,
  chainId: string
): EvmGasPaymentChain | undefined {
  return EVM_GAS_PAYMENT_CHAINS[networkMode]?.find(item => item.chainId === chainId)
}

/** `chainId` is CAIP-2, for example `eip155:84532`. */
export function isEvmGasPaymentChainEnabled(
  networkMode: EvmGasPaymentNetworkMode,
  chainId: string
): boolean {
  return findChain(networkMode, chainId)?.enabled === true
}

/** Configured tokens for the chain, including chains that are not enabled yet. */
export function listEvmGasPaymentTokens(
  networkMode: EvmGasPaymentNetworkMode,
  chainId: string
): readonly EvmGasPaymentToken[] {
  return findChain(networkMode, chainId)?.tokens ?? []
}

/** Portfolio asset ids for every configured token, including chains that are not enabled. */
export function listEvmGasPaymentAssetIds(
  networkMode: EvmGasPaymentNetworkMode
): readonly string[] {
  return EVM_GAS_PAYMENT_CHAINS[networkMode].flatMap(chain =>
    chain.tokens.map(token => `${chain.chainId}/erc20:${token.address.toLowerCase()}`)
  )
}
