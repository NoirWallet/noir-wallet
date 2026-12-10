import { parseSiweMessage } from 'viem/siwe'
import type { ConfidentialSignedPayload } from '@/core/transactions/confidential-funding'
import { BASE58_ALPHABET } from '../base58'
import {
  isRecord,
  optionalString,
  requestJson,
  requiredString,
  requireSwapToken,
  swapUrl
} from './api'
import type {
  ConfidentialFundingContext,
  ConfidentialOrderAuthChallenge,
  ConfidentialOrderAuthToken
} from './types'

function erc191ProofSignature(value: string): string {
  if (!value.startsWith('secp256k1:')) throw new Error('Wallet history signature is invalid')
  const encoded = value.slice('secp256k1:'.length)
  let number = 0n
  for (const character of encoded) {
    const digit = BASE58_ALPHABET.indexOf(character)
    if (digit < 0) throw new Error('Wallet history signature is invalid')
    number = number * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (number > 0n) {
    bytes.unshift(Number(number & 255n))
    number >>= 8n
  }
  for (const character of encoded) {
    if (character !== '1') break
    bytes.unshift(0)
  }
  if (bytes.length !== 65 || (bytes[64] !== 0 && bytes[64] !== 1)) {
    throw new Error('Wallet history signature is invalid')
  }
  bytes[64] += 27
  return `0x${bytes.map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function assertReadonlyHistoryMessage(
  message: string,
  input: {
    readonly walletAddress: string
    readonly chainId: string
    readonly challengeId: string
    readonly expiresAt: string
  },
  requestOrigin: string | undefined
): void {
  if (!requestOrigin) throw new Error('Wallet history request origin is unavailable')
  const origin = new URL(requestOrigin)
  const parsed = parseSiweMessage(message)
  const resources = parsed.resources ?? []
  const walletResource = `urn:rhea:wallet:evm:${input.walletAddress.toLowerCase()}`
  if (
    parsed.domain !== origin.host ||
    parsed.uri !== requestOrigin ||
    (parsed.scheme !== undefined && parsed.scheme !== origin.protocol.slice(0, -1)) ||
    parsed.version !== '1' ||
    parsed.address?.toLowerCase() !== input.walletAddress.toLowerCase() ||
    parsed.chainId !== Number(input.chainId) ||
    parsed.requestId !== input.challengeId ||
    parsed.statement !== 'Authorize read-only access to confidential Unified Swap history.' ||
    parsed.expirationTime?.getTime() !== Date.parse(input.expiresAt) ||
    !parsed.issuedAt ||
    parsed.issuedAt.getTime() > Date.now() + 60_000 ||
    !parsed.nonce ||
    resources.length !== 3 ||
    !resources.includes('urn:rhea:swap:history:confidential:read') ||
    !resources.some(resource => resource.toLowerCase() === walletResource) ||
    !resources.some(resource => /^urn:rhea:app:ak_[a-zA-Z0-9]+$/.test(resource))
  ) {
    throw new Error('Wallet history signing request is not read-only or does not match account')
  }
}

export async function createOrderAuthChallenge(
  context: ConfidentialFundingContext,
  input: {
    readonly walletAddress: string
    readonly chainId: string
    readonly identityKey?: string
    readonly mcaAccountId?: string
  }
): Promise<ConfidentialOrderAuthChallenge> {
  const walletAddress = input.walletAddress.trim()
  const chainId = input.chainId.trim()
  if (
    !/^0x[0-9a-fA-F]{40}$/.test(walletAddress) ||
    !/^[1-9][0-9]*$/.test(chainId) ||
    !Number.isSafeInteger(Number(chainId))
  ) {
    throw new Error('Wallet history identity is invalid')
  }
  const value = await requestJson(
    swapUrl(context, '/api/swap/history/auth/challenge'),
    {
      method: 'POST',
      json: {
        chainFamily: 'evm',
        chainId,
        walletAddress,
        ...(input.identityKey ? { identityKey: input.identityKey } : {}),
        ...(input.mcaAccountId ? { mcaAccountId: input.mcaAccountId } : {})
      }
    },
    requireSwapToken(context)
  )
  if (!isRecord(value) || !isRecord(value.signingInput)) {
    throw new Error('Wallet history challenge is invalid')
  }
  const principalType = input.mcaAccountId ? 'mca' : 'wallet'
  const mcaAccountId = value.mcaAccountId
  const queryAddress = requiredString(value, 'queryAddress', 'Wallet history query address')
  const expectedQueryAddress = input.mcaAccountId?.trim() || walletAddress
  const expiry = requiredString(value, 'expiresAt', 'Wallet history challenge expiry')
  if (
    value.chainFamily !== 'evm' ||
    value.chainId !== chainId ||
    optionalString(value, 'address')?.toLowerCase() !== walletAddress.toLowerCase() ||
    optionalString(value, 'walletAddress')?.toLowerCase() !== walletAddress.toLowerCase() ||
    value.signingMethod !== 'personal_sign' ||
    value.principalType !== principalType ||
    (principalType === 'mca'
      ? typeof mcaAccountId !== 'string' ||
        mcaAccountId.toLowerCase() !== input.mcaAccountId?.toLowerCase()
      : mcaAccountId !== null) ||
    queryAddress.toLowerCase() !== expectedQueryAddress.toLowerCase() ||
    optionalString(value, 'identityKey')?.toLowerCase() !== walletAddress.toLowerCase() ||
    (input.identityKey &&
      optionalString(value, 'identityKey')?.toLowerCase() !== input.identityKey.toLowerCase()) ||
    !Number.isFinite(Date.parse(expiry)) ||
    Date.parse(expiry) <= Date.now()
  ) {
    throw new Error('Wallet history challenge does not match account or network')
  }
  const challengeId = requiredString(value, 'challengeId', 'Wallet history challenge ID')
  const message = requiredString(value.signingInput, 'message', 'Wallet history message')
  assertReadonlyHistoryMessage(
    message,
    { walletAddress, chainId, challengeId, expiresAt: expiry },
    context.historyRequestOrigin
  )
  return Object.freeze({
    challengeId,
    expiresAt: expiry,
    chainFamily: 'evm' as const,
    chainId,
    walletAddress,
    identityKey: requiredString(value, 'identityKey', 'Wallet history identity'),
    principalType,
    queryAddress,
    mcaAccountId: principalType === 'mca' ? input.mcaAccountId!.trim() : null,
    signingMethod: 'personal_sign' as const,
    message
  })
}

export async function authenticateOrderChallenge(
  context: ConfidentialFundingContext,
  challenge: ConfidentialOrderAuthChallenge,
  signed: ConfidentialSignedPayload
): Promise<ConfidentialOrderAuthToken> {
  if (
    signed.standard !== 'erc191' ||
    signed.payload !== challenge.message ||
    Date.parse(challenge.expiresAt) <= Date.now()
  ) {
    throw new Error('Wallet history signature does not match challenge')
  }
  assertReadonlyHistoryMessage(challenge.message, challenge, context.historyRequestOrigin)
  const value = await requestJson(
    swapUrl(context, '/api/swap/history/auth/verify'),
    {
      method: 'POST',
      json: {
        challengeId: challenge.challengeId,
        proof: { signature: erc191ProofSignature(signed.signature) }
      }
    },
    requireSwapToken(context)
  )
  if (
    !isRecord(value) ||
    value.tokenType !== 'Bearer' ||
    value.scope !== 'swap:history:confidential:read' ||
    value.principalType !== challenge.principalType ||
    value.queryAddress !== challenge.queryAddress ||
    value.mcaAccountId !== challenge.mcaAccountId
  ) {
    throw new Error('Wallet history authorization does not match challenge')
  }
  const expiry = requiredString(value, 'expiresAt', 'Wallet history token expiry')
  if (!Number.isFinite(Date.parse(expiry)) || Date.parse(expiry) <= Date.now()) {
    throw new Error('Wallet history token expiry is invalid')
  }
  return Object.freeze({
    token: requiredString(value, 'token', 'Wallet history token'),
    expiresAt: expiry,
    queryAddress: challenge.queryAddress,
    principalType: challenge.principalType,
    mcaAccountId: challenge.mcaAccountId
  })
}
