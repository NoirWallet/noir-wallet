import { assertSponsoredCallData } from './calldata'
import { DELEGATE, EIP7702_INIT_CODE_FACTORY, ENTRY_POINT, PAYMASTER } from './constants'
import { GasWorkerError, policyError } from './errors'
import {
  isAddress,
  isBytes32,
  isHexData,
  isHexQuantity,
  isRecord,
  parseChainId,
  sameAddress
} from './hex'

export const EVM_GAS_POLICY_PROTOCOL = {
  entryPoint: ENTRY_POINT,
  delegate: DELEGATE,
  paymaster: PAYMASTER
} as const

export interface EvmGasPolicyToken {
  readonly address: string
  readonly symbol: 'USDC' | 'USDT'
  readonly decimals: 6 | 18
  readonly approveResetRequired: boolean
}

export interface EvmGasPolicyChain {
  readonly chainId: `eip155:${number}`
  readonly numericChainId: string
  readonly tokens: readonly EvmGasPolicyToken[]
}

interface TokenInput {
  readonly address: EvmGasPolicyToken['address']
  readonly symbol: EvmGasPolicyToken['symbol']
  readonly decimals: EvmGasPolicyToken['decimals']
  readonly approveResetRequired?: boolean
}

function token(input: TokenInput): EvmGasPolicyToken {
  return Object.freeze({
    address: input.address,
    symbol: input.symbol,
    decimals: input.decimals,
    approveResetRequired: input.approveResetRequired === true
  })
}

function policyChain(
  chainId: EvmGasPolicyChain['chainId'],
  tokens: readonly EvmGasPolicyToken[]
): EvmGasPolicyChain {
  const numericChainId = chainId.slice('eip155:'.length)
  return Object.freeze({ chainId, numericChainId, tokens: Object.freeze(tokens) })
}

/** Same token addresses as the extension `EVM_GAS_PAYMENT_CHAINS` config. USDC is listed before USDT. */
export const EVM_GAS_POLICY_CHAINS: {
  readonly mainnet: readonly EvmGasPolicyChain[]
  readonly testnet: readonly EvmGasPolicyChain[]
} = Object.freeze({
  mainnet: Object.freeze([
    policyChain('eip155:1', [
      token({ address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 }),
      token({
        address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
        symbol: 'USDT',
        decimals: 6,
        approveResetRequired: true
      })
    ]),
    policyChain('eip155:8453', [
      token({ address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 }),
      token({ address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', symbol: 'USDT', decimals: 6 })
    ]),
    policyChain('eip155:42161', [
      token({ address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', decimals: 6 }),
      token({ address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', symbol: 'USDT', decimals: 6 })
    ]),
    policyChain('eip155:137', [
      token({ address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', decimals: 6 }),
      token({ address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', symbol: 'USDT', decimals: 6 })
    ]),
    policyChain('eip155:56', [
      token({
        address: '0x55d398326f99059fF775485246999027B3197955',
        symbol: 'USDT',
        decimals: 18
      })
    ])
  ]),
  testnet: Object.freeze([
    policyChain('eip155:84532', [
      token({ address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', symbol: 'USDC', decimals: 6 })
    ]),
    policyChain('eip155:11155111', [
      token({ address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', symbol: 'USDC', decimals: 6 })
    ]),
    policyChain('eip155:421614', [
      token({ address: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', symbol: 'USDC', decimals: 6 })
    ]),
    policyChain('eip155:80002', [
      token({ address: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', symbol: 'USDC', decimals: 6 })
    ])
  ])
})

const CHAINS_BY_NUMERIC = new Map<string, EvmGasPolicyChain>(
  [...EVM_GAS_POLICY_CHAINS.mainnet, ...EVM_GAS_POLICY_CHAINS.testnet].map(chain => [
    chain.numericChainId,
    chain
  ])
)

export const GAS_METHOD_TIMEOUT_MS = {
  pimlico_getUserOperationGasPrice: 8_000,
  pimlico_getTokenQuotes: 8_000,
  eth_getUserOperationReceipt: 8_000,
  pimlico_getUserOperationStatus: 8_000,
  pm_getPaymasterStubData: 12_000,
  eth_estimateUserOperationGas: 12_000,
  pm_getPaymasterData: 12_000,
  eth_sendUserOperation: 20_000
} as const

export type GasRpcMethod = keyof typeof GAS_METHOD_TIMEOUT_MS

const USER_OP_METHODS = new Set<GasRpcMethod>([
  'pm_getPaymasterStubData',
  'eth_estimateUserOperationGas',
  'pm_getPaymasterData',
  'eth_sendUserOperation'
])

const USER_OP_FIELDS = new Set([
  'sender',
  'nonce',
  'callData',
  'callGasLimit',
  'verificationGasLimit',
  'preVerificationGas',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'paymaster',
  'paymasterVerificationGasLimit',
  'paymasterPostOpGasLimit',
  'paymasterData',
  'signature',
  'eip7702Auth',
  'factory',
  'factoryData'
])

export type JsonRpcId = number | string | null

export interface ValidatedGasRpc {
  readonly id: JsonRpcId
  readonly method: GasRpcMethod
  readonly numericChainId: string
  readonly params: readonly unknown[]
  readonly quoteTokens?: ReadonlySet<string>
  readonly userOpHash?: string
}

export function isKnownGasChain(numericChainId: string): boolean {
  return CHAINS_BY_NUMERIC.has(numericChainId)
}

export function checksumToken(numericChainId: string, address: string): string | null {
  const chain = CHAINS_BY_NUMERIC.get(numericChainId)
  const match = chain?.tokens.find(item => sameAddress(item.address, address))
  return match?.address ?? null
}

export function validateGasRpcRequest(numericChainId: string, payload: unknown): ValidatedGasRpc {
  if (!isKnownGasChain(numericChainId)) throw policyError('Chain is not allowed')
  const id = parseId(isRecord(payload) ? payload.id : undefined)
  if (
    !isRecord(payload) ||
    payload.jsonrpc !== '2.0' ||
    id === undefined ||
    typeof payload.method !== 'string'
  ) {
    throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
  }
  if (!isGasMethod(payload.method))
    throw new GasWorkerError(400, 'method-not-allowed', 'Method not found')
  if (!Array.isArray(payload.params))
    throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
  const method = payload.method
  const params = validateParams(method, numericChainId, payload.params)
  return {
    id,
    method,
    numericChainId,
    params,
    quoteTokens: method === 'pimlico_getTokenQuotes' ? quoteTokenSet(params) : undefined,
    userOpHash:
      method === 'eth_getUserOperationReceipt' || method === 'pimlico_getUserOperationStatus'
        ? (params[0] as string).toLowerCase()
        : undefined
  }
}

function isGasMethod(method: string): method is GasRpcMethod {
  return Object.hasOwn(GAS_METHOD_TIMEOUT_MS, method)
}

function parseId(value: unknown): JsonRpcId | undefined {
  if (value === null) return null
  if (typeof value === 'string' && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value))
    return value
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  return undefined
}

function validateParams(
  method: GasRpcMethod,
  numericChainId: string,
  params: readonly unknown[]
): readonly unknown[] {
  if (method === 'pimlico_getUserOperationGasPrice') {
    if (params.length !== 0) throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
    return params
  }
  if (method === 'pimlico_getTokenQuotes') return validateQuotes(numericChainId, params)
  if (method === 'eth_getUserOperationReceipt' || method === 'pimlico_getUserOperationStatus') {
    return validateHashParams(params)
  }
  if (method === 'pm_getPaymasterStubData' || method === 'pm_getPaymasterData') {
    return validatePaymasterParams(method, numericChainId, params)
  }
  return validateBundlerParams(method, numericChainId, params)
}

function validateHashParams(params: readonly unknown[]): readonly unknown[] {
  if (params.length !== 1 || !isBytes32(params[0]))
    throw policyError('User operation hash is not allowed')
  return params
}

function validateQuotes(numericChainId: string, params: readonly unknown[]): readonly unknown[] {
  if (
    params.length !== 3 ||
    !isRecord(params[0]) ||
    Object.keys(params[0]).some(key => key !== 'tokens')
  ) {
    throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
  }
  requireEntryPoint(params[1])
  requireChainId(params[2], numericChainId)
  const tokens = params[0].tokens
  if (!Array.isArray(tokens) || tokens.length < 1 || tokens.length > 8)
    throw policyError('Token is not allowed')
  const seen = new Set<string>()
  for (const tokenAddress of tokens) {
    if (typeof tokenAddress !== 'string' || !checksumToken(numericChainId, tokenAddress)) {
      throw policyError('Token is not allowed')
    }
    const key = tokenAddress.toLowerCase()
    if (seen.has(key)) throw policyError('Token is not allowed')
    seen.add(key)
  }
  return params
}

function quoteTokenSet(params: readonly unknown[]): ReadonlySet<string> {
  const query = params[0]
  if (!isRecord(query) || !Array.isArray(query.tokens)) return new Set()
  return new Set(
    query.tokens
      .filter((item): item is string => typeof item === 'string')
      .map(item => item.toLowerCase())
  )
}

function validatePaymasterParams(
  method: 'pm_getPaymasterStubData' | 'pm_getPaymasterData',
  numericChainId: string,
  params: readonly unknown[]
): readonly unknown[] {
  if (params.length !== 4) throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
  requireEntryPoint(params[1])
  requireChainId(params[2], numericChainId)
  const feeToken = requireContextToken(params[3], numericChainId)
  const userOp = sanitizeUserOperation(method, numericChainId, params[0], feeToken)
  return [userOp, params[1], params[2], { token: feeToken }]
}

function validateBundlerParams(
  method: 'eth_estimateUserOperationGas' | 'eth_sendUserOperation',
  numericChainId: string,
  params: readonly unknown[]
): readonly unknown[] {
  if (params.length !== 2) throw new GasWorkerError(400, 'invalid-request', 'Invalid request')
  requireEntryPoint(params[1])
  return [sanitizeUserOperation(method, numericChainId, params[0]), params[1]]
}

function requireEntryPoint(value: unknown): void {
  if (typeof value !== 'string' || !sameAddress(value, ENTRY_POINT)) {
    throw policyError('Entry point is not allowed')
  }
}

function requireChainId(value: unknown, numericChainId: string): void {
  const chainId = parseChainId(value)
  if (chainId === null || chainId === 0n || chainId !== BigInt(numericChainId)) {
    throw policyError('Chain id does not match')
  }
}

function requireContextToken(value: unknown, numericChainId: string): string {
  if (!isRecord(value) || Object.keys(value).length !== 1 || !('token' in value)) {
    throw policyError('Token is not allowed')
  }
  if (typeof value.token !== 'string') throw policyError('Token is not allowed')
  const checksum = checksumToken(numericChainId, value.token)
  if (!checksum) throw policyError('Token is not allowed')
  return checksum
}

function sanitizeUserOperation(
  method: GasRpcMethod,
  numericChainId: string,
  value: unknown,
  feeToken?: string
): Record<string, unknown> {
  if (!USER_OP_METHODS.has(method)) throw policyError('User operation is not allowed')
  if (!isRecord(value)) throw policyError('User operation is not allowed')
  if (Object.keys(value).some(key => !USER_OP_FIELDS.has(key))) {
    throw policyError('User operation is not allowed')
  }
  if (!isAddress(value.sender)) throw policyError('User operation is not allowed')
  for (const field of [
    'nonce',
    'callGasLimit',
    'verificationGasLimit',
    'preVerificationGas',
    'maxFeePerGas',
    'maxPriorityFeePerGas'
  ]) {
    if (!isHexQuantity(value[field])) throw policyError('User operation is not allowed')
  }
  if (typeof value.callData !== 'string') throw policyError('Call data is not allowed')
  requirePaymaster(method, value.paymaster)
  requireOptionalQuantity(value.paymasterVerificationGasLimit, method === 'pm_getPaymasterStubData')
  requireOptionalQuantity(value.paymasterPostOpGasLimit, method === 'pm_getPaymasterStubData')
  requirePaymasterData(method, value.paymasterData)
  requireSignature(method, value.signature)
  requireDelegationFactory(value.factory, value.factoryData, value.eip7702Auth)
  validateAuthorization(value.eip7702Auth, numericChainId)
  assertSponsoredCallData(value.callData, {
    paymaster: PAYMASTER,
    feeToken,
    isFeeToken: address => checksumToken(numericChainId, address) !== null
  })
  const sanitized: Record<string, unknown> = {}
  for (const field of USER_OP_FIELDS) {
    if (field in value) sanitized[field] = value[field]
  }
  return sanitized
}

function requirePaymaster(method: GasRpcMethod, value: unknown): void {
  if (value === undefined || value === null) {
    if (method === 'pm_getPaymasterStubData') return
    throw policyError('Paymaster is not allowed')
  }
  if (typeof value !== 'string' || !sameAddress(value, PAYMASTER)) {
    throw policyError('Paymaster is not allowed')
  }
}

function requireOptionalQuantity(value: unknown, allowNull: boolean): void {
  if (value === undefined || (allowNull && value === null)) return
  if (!isHexQuantity(value)) throw policyError('User operation is not allowed')
}

function requirePaymasterData(method: GasRpcMethod, value: unknown): void {
  if (value === undefined || value === null) {
    if (method !== 'eth_sendUserOperation') return
    throw policyError('Paymaster is not allowed')
  }
  if (!isHexData(value, 2048)) throw policyError('Paymaster is not allowed')
  if (method === 'eth_sendUserOperation' && value === '0x')
    throw policyError('Paymaster is not allowed')
}

function requireSignature(method: GasRpcMethod, value: unknown): void {
  if (value === undefined || value === null) {
    if (method === 'eth_sendUserOperation') throw policyError('User operation is not allowed')
    return
  }
  if (!isHexData(value, 128)) throw policyError('User operation is not allowed')
  if (method === 'eth_sendUserOperation' && (value.length - 2) / 2 < 64) {
    throw policyError('User operation is not allowed')
  }
}

function requireDelegationFactory(
  factory: unknown,
  factoryData: unknown,
  authorization: unknown
): void {
  const hasAuthorization = authorization !== undefined && authorization !== null
  const factoryDataPresent =
    factoryData !== undefined && factoryData !== null && factoryData !== '0x'
  if (!hasAuthorization) {
    if ((factory !== undefined && factory !== null) || factoryDataPresent) {
      throw policyError('User operation is not allowed')
    }
    return
  }
  if (
    typeof factory !== 'string' ||
    !sameAddress(factory, EIP7702_INIT_CODE_FACTORY) ||
    factoryDataPresent
  ) {
    throw policyError('User operation is not allowed')
  }
}

function validateAuthorization(value: unknown, numericChainId: string): void {
  if (value === undefined || value === null) return
  if (!isRecord(value)) throw policyError('Delegate is not allowed')
  for (const key of Object.keys(value)) {
    if (!['address', 'chainId', 'nonce', 'r', 's', 'yParity', 'v'].includes(key)) {
      throw policyError('Delegate is not allowed')
    }
  }
  if (!isAddress(value.address) || !sameAddress(value.address, DELEGATE)) {
    throw policyError('Delegate is not allowed')
  }
  const chainId = parseChainId(value.chainId)
  if (chainId === null || chainId === 0n || chainId !== BigInt(numericChainId)) {
    throw policyError('Chain id does not match')
  }
  if (!isHexQuantity(value.nonce) || !isBytes32(value.r) || !isBytes32(value.s)) {
    throw policyError('Delegate is not allowed')
  }
  if (value.yParity !== undefined && !isYParity(value.yParity))
    throw policyError('Delegate is not allowed')
  if (value.v !== undefined && !isSignatureV(value.v)) throw policyError('Delegate is not allowed')
}

function isYParity(value: unknown): boolean {
  return (
    value === 0 ||
    value === 1 ||
    value === '0x0' ||
    value === '0x1' ||
    value === '0x00' ||
    value === '0x01'
  )
}

function isSignatureV(value: unknown): boolean {
  if (value === 0 || value === 1 || value === 27 || value === 28) return true
  return (
    typeof value === 'string' &&
    ['0x0', '0x1', '0x00', '0x01', '0x1b', '0x1c', '0x1B', '0x1C'].includes(value)
  )
}
