import { INTENTS_CONTRACT, VERSIONED_NONCE_PREFIX } from './constants'
import { isRecord, oneClickUrl, requestJson, requiredString, optionalString } from './api'
import type {
  ConfidentialAuthPayload,
  ConfidentialFundingContext,
  ConfidentialSession
} from './types'
import type { ConfidentialSignedPayload } from '@/core/transactions/confidential-funding'

function base64Encode(value: Uint8Array): string {
  let binary = ''
  for (const byte of value) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function parseSession(value: unknown, previous?: ConfidentialSession): ConfidentialSession {
  if (!isRecord(value)) throw new Error('Confidential session response is invalid')
  const expiresIn = Number(value.expiresIn)
  const refreshExpiresIn = Number(value.refreshExpiresIn)
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error('Confidential access token expiry is invalid')
  }
  const now = Date.now()
  return Object.freeze({
    accessToken: requiredString(value, 'accessToken', 'Confidential access token'),
    refreshToken: optionalString(value, 'refreshToken') ?? previous?.refreshToken ?? '',
    expiresAt: now + expiresIn * 1_000,
    refreshExpiresAt:
      Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
        ? now + refreshExpiresIn * 1_000
        : (previous?.refreshExpiresAt ?? 0)
  })
}

export async function createAuthPayload(
  context: ConfidentialFundingContext,
  signerId: string,
  signerChainFamily: 'evm' | 'near' = 'evm'
): Promise<ConfidentialAuthPayload> {
  const response = await requestJson(context.nearRpcUrl, {
    method: 'POST',
    json: {
      jsonrpc: '2.0',
      id: 'confidential-auth-salt',
      method: 'query',
      params: {
        request_type: 'call_function',
        finality: 'final',
        account_id: INTENTS_CONTRACT,
        method_name: 'current_salt',
        args_base64: 'e30='
      }
    }
  })
  if (!isRecord(response) || !isRecord(response.result) || !Array.isArray(response.result.result)) {
    throw new Error('NEAR Intents nonce salt response is invalid')
  }
  const encoded = String.fromCharCode(...response.result.result.map(Number))
  const saltHex = JSON.parse(encoded) as unknown
  if (typeof saltHex !== 'string' || !/^[0-9a-fA-F]{8}$/.test(saltHex)) {
    throw new Error('NEAR Intents nonce salt is invalid')
  }
  const now = new Date()
  const deadline = new Date(now.getTime() + 5 * 60_000)
  const nonce = new Uint8Array(32)
  nonce.set(VERSIONED_NONCE_PREFIX, 0)
  nonce[4] = 0
  nonce.set(
    Uint8Array.from(saltHex.match(/.{2}/g) ?? [], byte => Number.parseInt(byte, 16)),
    5
  )
  new DataView(nonce.buffer).setBigUint64(9, BigInt(deadline.getTime()) * 1_000_000n, true)
  const random = new Uint8Array(15)
  crypto.getRandomValues(random)
  new DataView(random.buffer).setBigInt64(0, BigInt(now.getTime()) * 1_000_000n, true)
  nonce.set(random, 17)
  const deadlineValue = deadline.toISOString()
  const nonceValue = base64Encode(nonce)
  if (signerChainFamily === 'near') {
    return Object.freeze({
      standard: 'nep413' as const,
      expiresAt: deadline.getTime(),
      payload: JSON.stringify({
        message: JSON.stringify({
          signer_id: signerId,
          deadline: deadlineValue,
          intents: []
        }),
        recipient: INTENTS_CONTRACT,
        nonce: nonceValue
      })
    })
  }
  return Object.freeze({
    standard: 'erc191' as const,
    expiresAt: deadline.getTime(),
    payload: JSON.stringify({
      signer_id: signerId,
      verifying_contract: INTENTS_CONTRACT,
      deadline: deadlineValue,
      nonce: nonceValue,
      intents: []
    })
  })
}

export async function authenticate(
  context: ConfidentialFundingContext,
  signedData: ConfidentialSignedPayload
): Promise<ConfidentialSession> {
  return parseSession(
    await requestJson(oneClickUrl(context, '/auth/authenticate'), {
      method: 'POST',
      json: { signedData }
    })
  )
}

export async function refresh(
  context: ConfidentialFundingContext,
  session: ConfidentialSession
): Promise<ConfidentialSession> {
  return parseSession(
    await requestJson(oneClickUrl(context, '/auth/refresh'), {
      method: 'POST',
      json: { refreshToken: session.refreshToken }
    }),
    session
  )
}
