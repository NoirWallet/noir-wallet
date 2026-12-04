import { hashAuthorization } from 'viem/utils'

import { credentialSession } from '@/background/credential-session'
import { EVM_GAS_PAYMENT_PROTOCOL } from '@/config/evm-gas-payment'
import { parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import { parseSigningSummary } from '@/core/keyring/domain/signing-summary-validation'
import type { Evm7702AuthorizationSummary } from '@/core/keyring/domain/signing-summary'
import { KeyringError } from '@/core/keyring/protocol/errors'
import { parseSigningCommandId, type SigningCommandId } from '@/core/keyring/ports/signing'
import { EvmGasPaymentError } from '@/infrastructure/chains/evm/gas-payment/errors'
import { recoverSponsoredAuthorizationAddress } from '@/infrastructure/chains/evm/gas-payment/user-operation'
import { BackgroundMultichainTransport } from './background-transport'
import { MultichainCommandClient } from './command-client'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_UINT64,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString
} from './raw-wallet-engine'

export interface Evm7702AuthorizationRequest {
  chainRef: string
  delegateAddress: `0x${string}`
  nonce: bigint
  walletId: string
  accountId: string
  address: `0x${string}`
  addressIndex: number
}

export interface Evm7702AuthorizationSignature {
  chainId: number
  address: `0x${string}`
  nonce: number
  yParity: 0 | 1
  r: `0x${string}`
  s: `0x${string}`
  hash: `0x${string}`
}

const ALLOWED_DELEGATE = EVM_GAS_PAYMENT_PROTOCOL.delegate
const MAX_SAFE_NONCE = BigInt(Number.MAX_SAFE_INTEGER)

function reject(message = 'The fee payment was rejected.'): never {
  throw new EvmGasPaymentError('account-rejected', message)
}

function sameAddress(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

function isAddress(value: string): value is `0x${string}` {
  return /^0x[0-9a-fA-F]{40}$/.test(value)
}

function isHex32(value: string): value is `0x${string}` {
  return /^0x[0-9a-f]{64}$/.test(value)
}

function readParity(value: unknown): 0 | 1 {
  if (value !== 0 && value !== 1) reject()
  return value
}

function assertSoftwareRequest(request: Evm7702AuthorizationRequest): {
  readonly walletId: KeyDomainId
  readonly numericChainId: number
  readonly nonce: number
} {
  if (
    typeof request.delegateAddress !== 'string' ||
    !isAddress(request.delegateAddress) ||
    !sameAddress(request.delegateAddress, ALLOWED_DELEGATE)
  ) {
    reject()
  }
  if (typeof request.chainRef !== 'string' || !/^eip155:[1-9][0-9]*$/.test(request.chainRef)) {
    reject()
  }
  const numericChainId = Number(request.chainRef.slice('eip155:'.length))
  if (!Number.isSafeInteger(numericChainId) || numericChainId <= 0) reject()
  if (request.chainRef !== `eip155:${numericChainId}`) reject()
  if (
    typeof request.nonce !== 'bigint' ||
    request.nonce < 0n ||
    request.nonce > MAX_UINT64 ||
    request.nonce > MAX_SAFE_NONCE
  ) {
    reject()
  }
  if (typeof request.address !== 'string' || !isAddress(request.address)) reject()
  if (
    !Number.isSafeInteger(request.addressIndex) ||
    request.addressIndex < 0 ||
    request.addressIndex > MAX_BIP32_INDEX
  ) {
    reject()
  }
  if (
    typeof request.accountId !== 'string' ||
    request.accountId.length === 0 ||
    request.accountId.length > 512 ||
    request.accountId.trim() !== request.accountId
  ) {
    reject()
  }
  let walletId: KeyDomainId
  try {
    walletId = parseKeyDomainId(request.walletId)
  } catch {
    reject()
  }
  return { walletId, numericChainId, nonce: Number(request.nonce) }
}

interface PreparedAuthorization {
  readonly commandId: SigningCommandId
  readonly executionKind: 'internal' | 'other'
  readonly summary: Evm7702AuthorizationSummary | null
}

function parsePreparedAuthorization(value: unknown, chainRef: string): PreparedAuthorization {
  const record = readRecord(value, 'Prepared EIP-7702 authorization')
  const commandId = parseSigningCommandId(readString(record.commandId, 'signing command id', 128))
  try {
    const execution = readRecord(record.execution, 'EIP-7702 authorization execution')
    const executionKind = execution.kind === 'internal' ? 'internal' : 'other'
    if (
      executionKind !== 'internal' ||
      record.chainId !== chainRef ||
      record.operation !== 'message'
    ) {
      return { commandId, executionKind, summary: null }
    }
    assertExactKeys(execution, ['kind'], [], 'EIP-7702 authorization execution')
    const parsed = parseSigningSummary(record.summary, {
      family: 'evm',
      chainId: parseChainId(chainRef).id,
      operation: 'message'
    })
    return {
      commandId,
      executionKind,
      summary: parsed.schema === 'evm.7702-authorization.v1' ? parsed : null
    }
  } catch {
    return { commandId, executionKind: 'other', summary: null }
  }
}

function parseConfirmedAuthorization(value: unknown): {
  readonly chainId: number
  readonly address: `0x${string}`
  readonly nonce: number
  readonly yParity: 0 | 1
  readonly r: `0x${string}`
  readonly s: `0x${string}`
  readonly hash: `0x${string}`
} {
  const record = readRecord(value, 'Signed EIP-7702 authorization')
  assertExactKeys(
    record,
    ['kind', 'signature', 'publicKey', 'address'],
    [],
    'Signed EIP-7702 authorization'
  )
  readLiteral(record.kind, ['signature'], 'signed EIP-7702 result kind')
  const signature = readRecord(record.signature, 'Signed EIP-7702 authorization signature')
  assertExactKeys(signature, ['encoding', 'value'], [], 'Signed EIP-7702 authorization signature')
  readLiteral(signature.encoding, ['utf8'], 'signed EIP-7702 signature encoding')
  const encoded = readString(signature.value, 'signed EIP-7702 signature', 4096)
  let parsed: unknown
  try {
    parsed = JSON.parse(encoded)
  } catch {
    reject()
  }
  const body = readRecord(parsed, 'Signed EIP-7702 authorization body')
  assertExactKeys(
    body,
    ['chainId', 'address', 'nonce', 'yParity', 'v', 'r', 's', 'hash'],
    [],
    'Signed EIP-7702 authorization body'
  )
  const yParity = readParity(body.yParity)
  if (body.v !== yParity) reject()
  const chainId = readSafeInteger(body.chainId, 'EIP-7702 chain id', Number.MAX_SAFE_INTEGER)
  if (chainId <= 0) reject()
  const nonce = readSafeInteger(body.nonce, 'EIP-7702 nonce')
  const address = readString(body.address, 'EIP-7702 delegate', 42)
  const r = readString(body.r, 'EIP-7702 r', 66)
  const s = readString(body.s, 'EIP-7702 s', 66)
  const hash = readString(body.hash, 'EIP-7702 hash', 66)
  if (!isAddress(address) || !isHex32(r) || !isHex32(s) || !isHex32(hash)) reject()
  return { chainId, address, nonce, yParity, r, s, hash }
}

function summaryMatches(
  summary: Evm7702AuthorizationSummary,
  request: Evm7702AuthorizationRequest,
  numericChainId: number,
  nonce: number
): boolean {
  return (
    summary.chainId === request.chainRef &&
    summary.fields.numericChainId === String(numericChainId) &&
    summary.fields.nonce === String(nonce) &&
    sameAddress(summary.fields.delegate, ALLOWED_DELEGATE) &&
    sameAddress(summary.fields.from, request.address) &&
    /^0x[0-9a-f]{64}$/.test(summary.fields.signingHash)
  )
}

export async function signEvm7702Authorization(
  request: Evm7702AuthorizationRequest,
  options?: { signal?: AbortSignal }
): Promise<Evm7702AuthorizationSignature> {
  const checked = assertSoftwareRequest(request)
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  const signal = options?.signal
  let preparedId: SigningCommandId | null = null
  try {
    const binding = await credentialSession.getCredentialBinding(checked.walletId)
    const prepared = await client.execute(
      {
        operation: 'signing.prepare',
        binding,
        payload: {
          kind: 'evm-7702-authorization',
          chainId: request.chainRef,
          addressIndex: request.addressIndex,
          delegate: ALLOWED_DELEGATE,
          nonce: String(checked.nonce)
        },
        ...(signal === undefined ? {} : { signal })
      },
      value => parsePreparedAuthorization(value, request.chainRef)
    )
    preparedId = prepared.commandId
    const summary = prepared.summary
    if (
      prepared.executionKind !== 'internal' ||
      summary === null ||
      !summaryMatches(summary, request, checked.numericChainId, checked.nonce)
    ) {
      await client.execute(
        {
          operation: 'signing.cancel',
          binding,
          payload: { signingCommandId: prepared.commandId },
          ...(signal === undefined ? {} : { signal })
        },
        () => true
      )
      preparedId = null
      reject(
        prepared.executionKind !== 'internal'
          ? 'Sponsored fees are available for software accounts.'
          : 'The fee payment was rejected.'
      )
    }
    const confirmed = await client.execute(
      {
        operation: 'signing.confirm',
        binding,
        payload: { signingCommandId: prepared.commandId },
        ...(signal === undefined ? {} : { signal })
      },
      parseConfirmedAuthorization
    )
    preparedId = null
    if (
      confirmed.chainId !== checked.numericChainId ||
      confirmed.nonce !== checked.nonce ||
      !sameAddress(confirmed.address, ALLOWED_DELEGATE) ||
      confirmed.hash.toLowerCase() !== summary.fields.signingHash.toLowerCase()
    ) {
      reject()
    }
    const authorization = {
      chainId: confirmed.chainId,
      address: confirmed.address,
      nonce: confirmed.nonce
    }
    const expectedHash = hashAuthorization(authorization)
    if (confirmed.hash.toLowerCase() !== expectedHash.toLowerCase()) reject()
    const recovered = recoverSponsoredAuthorizationAddress({
      ...authorization,
      yParity: confirmed.yParity,
      r: confirmed.r,
      s: confirmed.s
    })
    if (!sameAddress(recovered, request.address)) reject()
    return {
      chainId: confirmed.chainId,
      address: confirmed.address,
      nonce: confirmed.nonce,
      yParity: confirmed.yParity,
      r: confirmed.r,
      s: confirmed.s,
      hash: confirmed.hash
    }
  } catch (error) {
    if (preparedId !== null) {
      try {
        const binding = await credentialSession.getCredentialBinding(checked.walletId)
        await client.execute(
          {
            operation: 'signing.cancel',
            binding,
            payload: { signingCommandId: preparedId },
            ...(signal === undefined ? {} : { signal })
          },
          () => true
        )
      } catch {
        // The prepared request is already consumed or the session is gone.
      }
    }
    if (signal?.aborted) throw error
    if (error instanceof EvmGasPaymentError) throw error
    if (error instanceof KeyringError && error.code === 'SIGNING_COMMAND_CANCELLED') throw error
    reject()
  } finally {
    await client.destroy()
  }
}
