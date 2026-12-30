import { base58 } from '@scure/base'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/config/extension'
import { getNearNetworkConfigs } from '@/config/networks'
import { FetchResponseTooLargeError, FetchTimeoutError } from '@/lib/fetch'
import { formatBaseUnitAmount } from '@/lib/number-format'
import {
  NEAR_ED25519_SIGNATURE_BYTES,
  NEAR_ML_DSA_65_SIGNATURE_BYTES,
  parseNearAnyPublicKey
} from '@/core/chains/near'
import {
  directJsonRpcTransport,
  type JsonRpcHttpResponse,
  type JsonRpcTransport
} from '../json-rpc-failover-fetch'
import { parseChainId } from '@/core/chains/registry'

import {
  encodeNearFunctionArgs,
  hasExactKeys,
  isNearAccessKeyMissingResult,
  isRecord,
  parseNearAccountSnapshot,
  parseNearAccessKeyFeeConfig,
  MAXIMUM_NEAR_ACCESS_KEYS,
  NEAR_ACCESS_KEY_LIST_PAGE_LIMIT,
  parseNearAccessKeyList,
  parseNearAccessKeySnapshot,
  parseNearFinalBlock,
  parseNearFungibleTokenBalance,
  parseNearFungibleTokenRegistration,
  parseNearFunctionCallResult,
  parseNearNativeTransferCostConfig,
  readNearAccountId,
  readNearHash,
  readSafeUnsignedInteger,
  readU128
} from './near-rpc-codecs'
import {
  NearRpcError,
  type NearAccessKeyListSnapshot,
  type NearBroadcastRpc,
  type NearCommitBroadcastRpc,
  type NearReadRpc,
  type NearRpcClientConfig
} from './near-rpc-types'

export {
  NEAR_RPC_ERROR_CODES,
  NearRpcError,
  type NearAccessKeyFeeConfig,
  type NearAccessKeyPermission,
  type NearAccessKeyListSnapshot,
  type NearAccessKeySnapshot,
  type NearAccountSnapshot,
  type NearFinalBlockSnapshot,
  type NearFungibleTokenBalanceSnapshot,
  type NearGasCostComponents,
  type NearNativeTransferCostConfig,
  type NearReadRpc,
  type NearBroadcastRpc,
  type NearCommitBroadcastRpc,
  type NearRpcClientConfig,
  type NearRpcErrorCode,
  type NearTransactionStatus
} from './near-rpc-types'

const DEFAULT_MAXIMUM_RESPONSE_BYTES = 1024 * 1024
const MAXIMUM_TIMEOUT_MS = 60_000
const MAXIMUM_RESPONSE_BYTES = 4 * 1024 * 1024
const MAXIMUM_SIGNED_TRANSACTION_BYTES = 4 * 1024 * 1024
const BORSH_SIGNATURE_SCHEME_BYTES = 1
const BORSH_ED25519_SIGNATURE_BYTES = BORSH_SIGNATURE_SCHEME_BYTES + NEAR_ED25519_SIGNATURE_BYTES
const BORSH_ML_DSA_65_SIGNATURE_BYTES =
  BORSH_SIGNATURE_SCHEME_BYTES + NEAR_ML_DSA_65_SIGNATURE_BYTES
const NEAR_SIGNATURE_SCHEME_ED25519 = 0
const NEAR_SIGNATURE_SCHEME_ML_DSA_65 = 2

function parseSignedTransactionBase64(value: string): string {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const decodedBytes = value.length % 4 === 0 ? (value.length / 4) * 3 - padding : -1
  if (
    value.length === 0 ||
    value.length % 4 !== 0 ||
    decodedBytes <= 0 ||
    decodedBytes > MAXIMUM_SIGNED_TRANSACTION_BYTES ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new Error('Invalid NEAR signed transaction')
  }
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw new Error('Invalid NEAR signed transaction')
  }
  if (
    binary.length === 0 ||
    binary.length > MAXIMUM_SIGNED_TRANSACTION_BYTES ||
    btoa(binary) !== value
  ) {
    throw new Error('Invalid NEAR signed transaction')
  }
  return binary
}

function signedTransactionUnsignedOffset(binary: string): number {
  const mldsaOffset = binary.length - BORSH_ML_DSA_65_SIGNATURE_BYTES
  if (mldsaOffset > 0 && binary.charCodeAt(mldsaOffset) === NEAR_SIGNATURE_SCHEME_ML_DSA_65) {
    return mldsaOffset
  }
  const ed25519Offset = binary.length - BORSH_ED25519_SIGNATURE_BYTES
  if (ed25519Offset > 0 && binary.charCodeAt(ed25519Offset) === NEAR_SIGNATURE_SCHEME_ED25519) {
    return ed25519Offset
  }
  throw new Error('Invalid NEAR signed transaction')
}

async function signedTransactionHash(transactionBase64: string): Promise<string> {
  const binary = parseSignedTransactionBase64(transactionBase64)
  const signatureOffset = signedTransactionUnsignedOffset(binary)
  const unsigned = Uint8Array.from(binary.slice(0, signatureOffset), byte => byte.charCodeAt(0))
  return base58.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', unsigned)))
}

function parseRpcUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Invalid NEAR RPC URL')
  }
  const localDevelopmentHost =
    url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && localDevelopmentHost)) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0
  ) {
    throw new Error('NEAR RPC URL must be a credential-free HTTPS endpoint')
  }
  return url.toString()
}

function parseExpectedNetwork(chainIdValue: string) {
  const chainId = parseChainId(chainIdValue)
  if (chainId.namespace !== 'near') throw new Error('Invalid NEAR chain ID')
  const network = getNearNetworkConfigs().find(candidate => candidate.chainId === chainId.id)
  if (!network) throw new Error('Unsupported NEAR chain ID')
  return network
}

function containsRpcCause(value: unknown, expected: string, depth = 0): boolean {
  if (depth > 4 || !isRecord(value)) return false
  if (value.name === expected) return true
  return Object.values(value).some(candidate => containsRpcCause(candidate, expected, depth + 1))
}

const NEAR_YOCTO_DECIMALS = 24
const NEAR_BALANCE_FRACTION_DIGITS = 6
const NEAR_BALANCE_AMOUNT = String.raw`\d{1,3}(?:,\d{3})*(?:\.\d{1,6})?`
const NEAR_BALANCE_SHORTAGE_PATTERN = new RegExp(
  `^Not enough NEAR\\. Available (${NEAR_BALANCE_AMOUNT}) NEAR\\. Required (${NEAR_BALANCE_AMOUNT}) NEAR\\.$`
)

export function formatNearBalanceShortage(balanceYocto: string, requiredYocto: string): string {
  const available = formatBaseUnitAmount(
    balanceYocto,
    NEAR_YOCTO_DECIMALS,
    NEAR_BALANCE_FRACTION_DIGITS
  )
  const required = formatBaseUnitAmount(
    requiredYocto,
    NEAR_YOCTO_DECIMALS,
    NEAR_BALANCE_FRACTION_DIGITS
  )
  return `Not enough NEAR. Available ${available} NEAR. Required ${required} NEAR.`
}

/** The display sentence from formatNearBalanceShortage, including grouped amounts. */
export function readNearBalanceShortage(
  message: string
): Readonly<{ available: string; required: string }> | null {
  const match = NEAR_BALANCE_SHORTAGE_PATTERN.exec(message)
  if (!match) return null
  return Object.freeze({ available: match[1], required: match[2] })
}

function readNotEnoughBalance(
  value: unknown,
  depth = 0
): Readonly<{ balance: string; cost: string }> | null {
  if (depth > 6 || !isRecord(value)) return null
  const direct = value.NotEnoughBalance
  if (isRecord(direct)) {
    const { balance, cost } = direct
    if (
      typeof balance === 'string' &&
      typeof cost === 'string' &&
      /^(?:0|[1-9][0-9]{0,38})$/.test(balance) &&
      /^(?:0|[1-9][0-9]{0,38})$/.test(cost)
    ) {
      return Object.freeze({ balance, cost })
    }
    return null
  }
  for (const candidate of Object.values(value)) {
    const found = readNotEnoughBalance(candidate, depth + 1)
    if (found) return found
  }
  return null
}

function parseRpcError(value: unknown): NearRpcError {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['code', 'message'], ['cause', 'data', 'name']) ||
    !Number.isSafeInteger(value.code) ||
    typeof value.message !== 'string' ||
    value.message.length === 0 ||
    value.message.length > 4_096
  ) {
    return new NearRpcError('invalid-response', 'Invalid NEAR RPC error response')
  }
  if (
    (value.name !== undefined &&
      (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 256)) ||
    (value.cause !== undefined && !isRecord(value.cause))
  ) {
    return new NearRpcError('invalid-response', 'Invalid NEAR RPC error response')
  }
  if (containsRpcCause(value, 'UNKNOWN_ACCOUNT')) {
    return new NearRpcError('account-not-found', 'NEAR account was not found')
  }
  if (containsRpcCause(value, 'UNKNOWN_ACCESS_KEY')) {
    return new NearRpcError('access-key-not-found', 'NEAR access key was not found')
  }
  if (containsRpcCause(value, 'UNKNOWN_TRANSACTION')) {
    return new NearRpcError('transaction-not-found', 'NEAR transaction was not found')
  }
  if (containsRpcCause(value, 'INVALID_TRANSACTION')) {
    const shortage = readNotEnoughBalance(value)
    return new NearRpcError(
      'rpc-error',
      shortage
        ? formatNearBalanceShortage(shortage.balance, shortage.cost)
        : 'NEAR transaction was rejected: INVALID_TRANSACTION'
    )
  }
  return new NearRpcError(
    value.code === 429 || value.code === -32_005 ? 'rate-limited' : 'rpc-error',
    'NEAR RPC request failed'
  )
}

function mapHttpError(status: number): NearRpcError {
  if (status === 401 || status === 403) {
    return new NearRpcError('unauthorized', 'NEAR RPC authorization failed')
  }
  if (status === 429) return new NearRpcError('rate-limited', 'NEAR RPC rate limit exceeded')
  return new NearRpcError('network-unavailable', 'NEAR RPC endpoint is unavailable')
}

export function createNearRpcClient(
  config: NearRpcClientConfig,
  fetchImplementation?: typeof fetch,
  transport: JsonRpcTransport = directJsonRpcTransport
): NearReadRpc & NearBroadcastRpc & NearCommitBroadcastRpc {
  const expectedNetwork = parseExpectedNetwork(config.chainId)
  const rpcUrl = parseRpcUrl(config.rpcUrl)
  const timeoutMs = config.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const maximumResponseBytes = config.maximumResponseBytes ?? DEFAULT_MAXIMUM_RESPONSE_BYTES
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAXIMUM_TIMEOUT_MS) {
    throw new Error('Invalid NEAR RPC timeout')
  }
  if (
    !Number.isSafeInteger(maximumResponseBytes) ||
    maximumResponseBytes < 1_024 ||
    maximumResponseBytes > MAXIMUM_RESPONSE_BYTES
  ) {
    throw new Error('Invalid NEAR RPC response limit')
  }

  let requestId = 0
  const request = async (
    method:
      | 'status'
      | 'genesis_config'
      | 'query'
      | 'block'
      | 'gas_price'
      | 'EXPERIMENTAL_protocol_config'
      | 'tx'
      | 'broadcast_tx_async'
      | 'broadcast_tx_commit',
    params: readonly unknown[] | Readonly<Record<string, unknown>>,
    externalSignal?: AbortSignal,
    purpose?: 'transaction',
    expectedHash?: string
  ): Promise<unknown> => {
    if (externalSignal?.aborted) {
      throw new NearRpcError('cancelled', 'NEAR RPC request was cancelled')
    }
    requestId = requestId >= 2_147_483_647 ? 1 : requestId + 1
    const id = requestId
    const decode = (response: JsonRpcHttpResponse) => {
      if (!response.ok) throw mapHttpError(response.status)
      if (!response.validJson) {
        throw new NearRpcError('invalid-response', 'NEAR RPC response is not valid JSON')
      }
      const decoded = response.body
      if (!isRecord(decoded) || decoded.jsonrpc !== '2.0' || decoded.id !== id) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR RPC response envelope')
      }
      if (Object.prototype.hasOwnProperty.call(decoded, 'error')) {
        if (!hasExactKeys(decoded, ['jsonrpc', 'id', 'error'])) {
          throw new NearRpcError('invalid-response', 'Invalid NEAR RPC error envelope')
        }
        throw parseRpcError(decoded.error)
      }
      if (!hasExactKeys(decoded, ['jsonrpc', 'id', 'result'])) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR RPC result envelope')
      }
      if (expectedHash !== undefined && decoded.result !== expectedHash) {
        throw new NearRpcError('invalid-response', 'NEAR transaction hash mismatch')
      }
      return decoded.result
    }
    try {
      return await transport(
        rpcUrl,
        { jsonrpc: '2.0', id, method, params },
        {
          timeoutMs,
          maxBytes: maximumResponseBytes,
          signal: externalSignal,
          purpose,
          decode,
          isRejection: error => error instanceof NearRpcError && error.code === 'rpc-error'
        },
        fetchImplementation
      )
    } catch (error) {
      if (error instanceof NearRpcError) throw error
      if (externalSignal?.aborted || error instanceof FetchTimeoutError) {
        throw new NearRpcError(
          externalSignal?.aborted ? 'cancelled' : 'timeout',
          externalSignal?.aborted ? 'NEAR RPC request was cancelled' : 'NEAR RPC request timed out'
        )
      }
      if (error instanceof FetchResponseTooLargeError) {
        throw new NearRpcError('invalid-response', 'NEAR RPC response exceeds the allowed size')
      }
      throw new NearRpcError('network-unavailable', 'NEAR RPC request failed')
    }
  }

  const queryFunction = (
    contractId: string,
    methodName: string,
    args: Readonly<Record<string, unknown>>,
    finality: 'final' | 'optimistic',
    signal?: AbortSignal,
    purpose?: 'transaction'
  ) =>
    request(
      'query',
      {
        request_type: 'call_function',
        finality,
        account_id: contractId,
        method_name: methodName,
        args_base64: encodeNearFunctionArgs(args)
      },
      signal,
      purpose
    )

  const viewFunction: NearReadRpc['viewFunction'] = async (
    contractId,
    methodName,
    args,
    options
  ) => {
    const result = await queryFunction(
      readNearAccountId(contractId, 'NEAR contract ID'),
      methodName,
      args,
      options?.finality ?? 'final',
      options?.signal
    )
    return parseNearFunctionCallResult(result, options?.maximumResultBytes).value
  }

  const readAccount = async (
    accountIdValue: string,
    finality: 'final' | 'optimistic',
    signal?: AbortSignal,
    purpose?: 'transaction'
  ) => {
    const accountId = readNearAccountId(accountIdValue, 'NEAR account ID')
    try {
      const result = await request(
        'query',
        Object.freeze({ request_type: 'view_account', finality, account_id: accountId }),
        signal,
        purpose
      )
      return parseNearAccountSnapshot(result, accountId)
    } catch (error) {
      if (error instanceof NearRpcError && error.code === 'account-not-found') return null
      throw error
    }
  }

  const readFungibleTokenRegistration = async (
    contractIdValue: string,
    accountIdValue: string,
    finality: 'final' | 'optimistic',
    signal?: AbortSignal,
    purpose?: 'transaction'
  ) => {
    const contractId = readNearAccountId(contractIdValue, 'NEAR fungible token contract ID')
    const accountId = readNearAccountId(accountIdValue, 'NEAR account ID')
    const result = await queryFunction(
      contractId,
      'storage_balance_of',
      { account_id: accountId },
      finality,
      signal,
      purpose
    )
    return parseNearFungibleTokenRegistration(result)
  }

  const listAccessKeys: NearReadRpc['listAccessKeys'] = async (accountIdValue, signal) => {
    const accountId = readNearAccountId(accountIdValue, 'NEAR account ID')
    const keys: NearAccessKeyListSnapshot['keys'][number][] = []
    const seenCursors = new Set<string>()
    let afterKey: string | undefined
    let blockHash: string | undefined
    let blockHeight: number | undefined
    for (;;) {
      const page = parseNearAccessKeyList(
        await request(
          'query',
          Object.freeze(
            afterKey === undefined
              ? {
                  request_type: 'view_access_key_list',
                  finality: 'final',
                  account_id: accountId,
                  limit: NEAR_ACCESS_KEY_LIST_PAGE_LIMIT
                }
              : {
                  request_type: 'view_access_key_list',
                  block_id: blockHash,
                  account_id: accountId,
                  after_key: afterKey,
                  limit: NEAR_ACCESS_KEY_LIST_PAGE_LIMIT
                }
          ),
          signal
        ),
        accountId
      )
      if (blockHash === undefined) {
        blockHash = page.blockHash
        blockHeight = page.blockHeight
      }
      keys.push(...page.keys)
      if (keys.length > MAXIMUM_NEAR_ACCESS_KEYS) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR access key list response')
      }
      if (page.lastKey === undefined) break
      if (seenCursors.has(page.lastKey)) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR access key list cursor')
      }
      seenCursors.add(page.lastKey)
      afterKey = page.lastKey
    }
    return Object.freeze({
      accountId,
      keys: Object.freeze(keys),
      blockHash: blockHash ?? '',
      blockHeight: blockHeight ?? 0
    })
  }

  const readListedAccessKey = async (
    accountId: string,
    publicKey: string,
    publicKeyHash: string,
    signal?: AbortSignal
  ) => {
    let listed: Awaited<ReturnType<typeof listAccessKeys>>
    try {
      listed = await listAccessKeys(accountId, signal)
    } catch (error) {
      if (error instanceof NearRpcError && error.code === 'account-not-found') return null
      throw error
    }
    const match = listed.keys.find(key =>
      listedMlDsaKeyMatches(key.publicKey, publicKey, publicKeyHash)
    )
    if (!match) return null
    return Object.freeze({
      accountId,
      publicKey,
      nonce: match.nonce,
      permission: match.permission,
      blockHash: listed.blockHash,
      blockHeight: listed.blockHeight
    })
  }

  return Object.freeze({
    viewFunction,
    assertExpectedChain: async (signal?: AbortSignal) => {
      const status = await request('status', [], signal)
      const genesis = await request('genesis_config', [], signal)
      const genesisBlock = await request(
        'block',
        Object.freeze({ block_id: expectedNetwork.genesisHeight }),
        signal
      )
      if (
        !isRecord(status) ||
        status.chain_id !== expectedNetwork.network ||
        !isRecord(status.sync_info) ||
        readNearHash(status.sync_info.latest_block_hash, 'NEAR status latest block hash').length ===
          0 ||
        !isRecord(genesis) ||
        genesis.chain_id !== expectedNetwork.network ||
        readSafeUnsignedInteger(genesis.genesis_height, 'NEAR genesis height') !==
          expectedNetwork.genesisHeight ||
        genesis.genesis_time !== expectedNetwork.genesisTime ||
        !isRecord(genesisBlock) ||
        !isRecord(genesisBlock.header) ||
        readSafeUnsignedInteger(genesisBlock.header.height, 'NEAR genesis block height') !==
          expectedNetwork.genesisHeight ||
        readNearHash(genesisBlock.header.hash, 'NEAR genesis block hash') !==
          expectedNetwork.genesisHash
      ) {
        throw new NearRpcError('chain-mismatch', 'NEAR RPC endpoint returned the wrong chain')
      }
    },
    getAccount: (accountId: string, signal?: AbortSignal, purpose?: 'transaction') =>
      readAccount(accountId, 'final', signal, purpose),
    getTransferRecipientAccount: (accountId: string, signal?: AbortSignal) =>
      readAccount(accountId, 'optimistic', signal, 'transaction'),
    listAccessKeys,
    getAccessKey: async (accountIdValue: string, publicKeyValue: string, signal?: AbortSignal) => {
      const accountId = readNearAccountId(accountIdValue, 'NEAR account ID')
      let publicKey: ReturnType<typeof parseNearAnyPublicKey>
      try {
        publicKey = parseNearAnyPublicKey(publicKeyValue)
      } catch {
        throw new NearRpcError('invalid-response', 'Invalid NEAR public key')
      }
      // The chain stores an ML-DSA key as ml-dsa-65-hash. view_access_key rejects that
      // prefix and does not find the full ml-dsa-65 key, so the key list is the lookup.
      if (publicKey.scheme === 'ml-dsa-65') {
        return readListedAccessKey(accountId, publicKey.publicKey, publicKey.publicKeyHash, signal)
      }
      try {
        const result = await request(
          'query',
          Object.freeze({
            request_type: 'view_access_key',
            finality: 'final',
            account_id: accountId,
            public_key: publicKey.publicKey
          }),
          signal
        )
        if (isNearAccessKeyMissingResult(result, publicKey.publicKey)) return null
        return parseNearAccessKeySnapshot(result, accountId, publicKey.publicKey)
      } catch (error) {
        // view_access_key reports UNKNOWN_ACCOUNT when the account itself is absent.
        // A key that only lives on a named account has no implicit account to view.
        if (
          error instanceof NearRpcError &&
          (error.code === 'access-key-not-found' || error.code === 'account-not-found')
        ) {
          return null
        }
        throw error
      }
    },
    getFinalBlock: async (signal?: AbortSignal) =>
      parseNearFinalBlock(await request('block', Object.freeze({ finality: 'final' }), signal)),
    getGasPrice: async (signal?: AbortSignal) => {
      const result = await request('gas_price', [null], signal)
      if (!isRecord(result) || !hasExactKeys(result, ['gas_price'])) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR gas price response')
      }
      return readU128(result.gas_price, 'NEAR gas price')
    },
    getNativeTransferCostConfig: async (signal?: AbortSignal) =>
      parseNearNativeTransferCostConfig(
        await request('EXPERIMENTAL_protocol_config', Object.freeze({ finality: 'final' }), signal),
        expectedNetwork.network
      ),
    getAccessKeyFeeConfig: async (signal?: AbortSignal) =>
      parseNearAccessKeyFeeConfig(
        await request('EXPERIMENTAL_protocol_config', Object.freeze({ finality: 'final' }), signal),
        expectedNetwork.network
      ),
    getTransactionStatus: async (
      transactionHashValue: string,
      signerIdValue: string,
      signal?: AbortSignal
    ) => {
      const transactionHash = readNearHash(transactionHashValue, 'NEAR transaction hash')
      const signerId = readNearAccountId(signerIdValue, 'NEAR transaction signer account ID')
      let result: unknown
      try {
        result = await request(
          'tx',
          Object.freeze({
            tx_hash: transactionHash,
            sender_account_id: signerId,
            wait_until: 'NONE'
          }),
          signal
        )
      } catch (error) {
        if (error instanceof NearRpcError && error.code === 'transaction-not-found') {
          return Object.freeze({ status: 'unknown' as const })
        }
        throw error
      }
      if (
        !isRecord(result) ||
        !isRecord(result.transaction) ||
        readNearHash(result.transaction.hash, 'NEAR transaction response hash') !==
          transactionHash ||
        typeof result.final_execution_status !== 'string'
      ) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR transaction status response')
      }
      const executionStatus = result.final_execution_status
      if (
        ![
          'NONE',
          'NOT_STARTED',
          'STARTED',
          'INCLUDED',
          'EXECUTED_OPTIMISTIC',
          'INCLUDED_FINAL',
          'EXECUTED',
          'FINAL'
        ].includes(executionStatus)
      ) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR transaction execution status')
      }
      const outcome = classifyNearExecutionOutcome(result)
      if (outcome === 'failure') {
        return Object.freeze({ status: 'failed' as const })
      }
      if (outcome === 'success' && executionStatus === 'FINAL') {
        return Object.freeze({ status: 'final' as const })
      }
      if (outcome === 'success') {
        // SuccessValue before FINAL has executed. Finality stays a separate status.
        return Object.freeze({ status: 'executed' as const })
      }
      if (executionStatus === 'FINAL') {
        // Missing receipts_outcome is incomplete, not final. Confirming lets the monitor retry.
        if (isNearSuccessValueStatus(result.status)) {
          return Object.freeze({ status: 'confirming' as const })
        }
        throw new NearRpcError('invalid-response', 'Invalid finalized NEAR transaction status')
      }
      return Object.freeze({ status: 'confirming' as const })
    },
    getFungibleTokenBalance: async (
      contractIdValue: string,
      accountIdValue: string,
      signal?: AbortSignal
    ) => {
      const contractId = readNearAccountId(contractIdValue, 'NEAR fungible token contract ID')
      const accountId = readNearAccountId(accountIdValue, 'NEAR account ID')
      const result = await queryFunction(
        contractId,
        'ft_balance_of',
        { account_id: accountId },
        'final',
        signal
      )
      return parseNearFungibleTokenBalance(result, contractId, accountId)
    },
    isFungibleTokenAccountRegistered: (
      contractId: string,
      accountId: string,
      signal?: AbortSignal,
      purpose?: 'transaction'
    ) => readFungibleTokenRegistration(contractId, accountId, 'final', signal, purpose),
    isTransferRecipientRegistered: (contractId: string, accountId: string, signal?: AbortSignal) =>
      readFungibleTokenRegistration(contractId, accountId, 'optimistic', signal, 'transaction'),
    broadcastSignedTransaction: async (transactionBase64: string, signal?: AbortSignal) => {
      const hash = await signedTransactionHash(transactionBase64)
      await request('broadcast_tx_async', [transactionBase64], signal, undefined, hash)
      return hash
    },
    broadcastSignedTransactionAndWait: async (transactionBase64: string, signal?: AbortSignal) => {
      parseSignedTransactionBase64(transactionBase64)
      const result = await request('broadcast_tx_commit', [transactionBase64], signal)
      if (
        !isRecord(result) ||
        !isRecord(result.transaction) ||
        typeof result.transaction.hash !== 'string' ||
        readNearHash(result.transaction.hash, 'NEAR transaction response hash').length === 0
      ) {
        throw new NearRpcError('invalid-response', 'Invalid NEAR committed transaction response')
      }
      return Object.freeze(result)
    }
  })
}

function isNearFailureStatus(status: unknown): boolean {
  if (!isRecord(status)) return false
  const keys = Object.keys(status)
  return keys.length === 1 && keys[0] === 'Failure' && isRecord(status.Failure)
}

function isNearSuccessValueStatus(status: unknown): boolean {
  if (!isRecord(status)) return false
  const keys = Object.keys(status)
  return keys.length === 1 && keys[0] === 'SuccessValue' && typeof status.SuccessValue === 'string'
}

function hasFailedNearReceipt(receiptsOutcome: unknown): boolean {
  if (!Array.isArray(receiptsOutcome)) return false
  return receiptsOutcome.some(
    receipt =>
      isRecord(receipt) && isRecord(receipt.outcome) && isNearFailureStatus(receipt.outcome.status)
  )
}

export function classifyNearExecutionOutcome(
  result: unknown
): 'failure' | 'success' | 'incomplete' {
  if (!isRecord(result)) return 'incomplete'
  if (isNearFailureStatus(result.status) || hasFailedNearReceipt(result.receipts_outcome)) {
    return 'failure'
  }
  if (
    isNearSuccessValueStatus(result.status) &&
    Array.isArray(result.receipts_outcome) &&
    !hasFailedNearReceipt(result.receipts_outcome)
  ) {
    return 'success'
  }
  return 'incomplete'
}

function listedMlDsaKeyMatches(listed: string, publicKey: string, publicKeyHash: string): boolean {
  if (listed === publicKey || listed === publicKeyHash) return true
  try {
    const parsed = parseNearAnyPublicKey(listed)
    return (
      parsed.scheme === 'ml-dsa-65' &&
      (parsed.publicKey === publicKey || parsed.publicKeyHash === publicKeyHash)
    )
  } catch {
    return false
  }
}
