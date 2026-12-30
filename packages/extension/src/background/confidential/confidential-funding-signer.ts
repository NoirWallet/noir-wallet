import { nearPrivateIdentityKind } from '@/core/chains/near/execution-capability'
import {
  nearFundingSource,
  resolveShieldLoginKind,
  type ShieldLoginKind
} from '@/core/accounts/confidential-identity'
import { loadNearMessageKeyFacts } from '@/infrastructure/chains/near/access-keys/storage'
import { nearAccessKeyChainId } from '@/core/chains/near/key-capabilities'
import type { ChainId } from '@/core/chains/domain'
import { supportsEvmConfidentialShield } from '@/core/chains/evm'
import { parseNearAccountId } from '@/core/chains/near'
import { parseChainId } from '@/core/chains/registry'
import type { ConfidentialSignedPayload } from '@/services/shield'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import { encodeNearFunctionArgs, isRecord } from '@/infrastructure/chains/near/near-rpc-codecs'
import { waitForDelayOrAbort } from '@/lib/async-utils'
import type { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import type {
  NearCommitBroadcastRpc,
  NearReadRpc
} from '@/infrastructure/chains/near/near-rpc-types'
import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'
import { assertNearNamedAccountSigningKey } from '@/infrastructure/chains/near/near-named-account-signing-key'
import { getEvmExecutionCapabilities } from '@/core/chains/evm/execution-capability'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type {
  EvmMessageExecution,
  EvmMessageRequest
} from '@/infrastructure/keyring/evm-message-signing'
import type { LedgerClusterTransfer } from '@/core/keyring/protocol/ledger-signing'
import {
  resolveIdentity,
  type EvmIdentityReaders
} from '@/infrastructure/chains/evm/evm-account-identity'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import {
  type ActiveEvmPortfolioContext,
  parsePreparedEvmTransfer,
  type PreparedEvmTransfer
} from '@/infrastructure/chains/evm'
import type { EvmTransactionSigning } from '@/infrastructure/keyring/evm-transaction-signing'

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const INTENTS_CONTRACT = 'intents.near'
const ADD_PUBLIC_KEY_GAS = '30000000000000'
const INTENTS_PUBLIC_KEY_WAIT_MS = 10_000
const INTENTS_PUBLIC_KEY_POLL_MS = 500

export interface ConfidentialNearSigningContext extends ActiveEvmPortfolioContext {
  readonly accountIndex: number
  readonly publicKey: string
}

export interface ConfidentialNearChain {
  readonly client: Pick<
    NearMultichainSigningClient,
    'deriveNearPea' | 'prepare' | 'confirm' | 'cancel'
  >
  readonly rpc: Pick<
    NearReadRpc & NearCommitBroadcastRpc,
    'viewFunction' | 'getAccessKey' | 'broadcastSignedTransactionAndWait'
  >
  readonly chainId: ChainId
  loadContext(chainId: ChainId): Promise<ConfidentialNearSigningContext | null>
}

function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''
  const digits = [0]
  for (const byte of bytes) {
    let carry = byte
    for (let index = 0; index < digits.length; index += 1) {
      carry += digits[index] << 8
      digits[index] = carry % 58
      carry = Math.floor(carry / 58)
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = Math.floor(carry / 58)
    }
  }
  let output = ''
  for (let index = 0; index < bytes.length - 1 && bytes[index] === 0; index += 1) output += '1'
  for (let index = digits.length - 1; index >= 0; index -= 1)
    output += BASE58_ALPHABET[digits[index]]
  return output
}

function parseSignature(value: string): Uint8Array {
  const hex = value.replace(/^0x/, '')
  if (!/^[0-9a-fA-F]{130}$/.test(hex)) throw new Error('Confidential ERC-191 signature is invalid')
  const bytes = Uint8Array.from(hex.match(/.{2}/g) ?? [], byte => Number.parseInt(byte, 16))
  if (bytes[64] === 27 || bytes[64] === 28) bytes[64] -= 27
  if (bytes[64] !== 0 && bytes[64] !== 1) {
    throw new Error('Confidential ERC-191 signature recovery byte is invalid')
  }
  return bytes
}

function encodeSignature(bytes: Uint8Array): string {
  return `secp256k1:${encodeBase58(bytes)}`
}

export type ConfidentialAuthIdentityKind = 'evm' | 'near'

export interface ConfidentialSigningIdentity {
  readonly kind: ConfidentialAuthIdentityKind
  readonly context: ActiveEvmPortfolioContext
  readonly address: string
  readonly addressIndex: number
  readonly peaAddress?: string
}

export function requireConfidentialPea(identity: ConfidentialSigningIdentity): string {
  if (!identity.peaAddress) throw new Error('Incognito is unavailable for this account')
  return identity.peaAddress
}

function assertDepositSource(
  identity: ConfidentialSigningIdentity,
  prepared: PreparedEvmTransfer,
  source: 'public' | 'private' = 'public'
): 'main' | 'private' {
  const address = source === 'private' ? requireConfidentialPea(identity) : identity.address
  if (
    prepared.from.toLowerCase() !== address.toLowerCase() ||
    prepared.addressIndex !== identity.addressIndex
  )
    throw new Error('Confidential funding deposit does not match the selected account')
  return source === 'private' ? 'private' : 'main'
}

export interface ConfidentialHardwareMessageReview {
  readonly purpose: NonNullable<EvmMessageRequest['purpose']>
  readonly validate: () => Promise<void>
}

export class ConfidentialFundingSigner {
  constructor(
    private readonly evm: {
      readonly transactions: EvmTransactionSigning
      readonly messages: EvmMessageExecution
      readonly readers: EvmIdentityReaders
    },
    private readonly loadContext: (chainId: ChainId) => Promise<ActiveEvmPortfolioContext | null>,
    private readonly runActiveOperation: <Result>(
      operation: () => Promise<Result>
    ) => Promise<Result> = operation => operation(),
    private readonly nearChain: ConfidentialNearChain | null = null
  ) {}

  private async assertCurrentIdentity(
    identity: ConfidentialSigningIdentity,
    chainId: ChainId
  ): Promise<ActiveEvmPortfolioContext> {
    const current = await this.resolveIdentity(chainId)
    if (
      current.context.chainAccount.scope.keyDomainId !==
        identity.context.chainAccount.scope.keyDomainId ||
      current.context.chainAccount.scope.accountId !==
        identity.context.chainAccount.scope.accountId ||
      current.kind !== identity.kind ||
      current.context.keyDomainSource.kind !== identity.context.keyDomainSource.kind ||
      !sameConfidentialAddress(current.address, identity.address) ||
      !sameOptionalConfidentialPea(current.peaAddress, identity.peaAddress) ||
      current.addressIndex !== identity.addressIndex ||
      (chainId === identity.context.chainAccount.scope.chainId &&
        (current.context.chainAccount.id !== identity.context.chainAccount.id ||
          current.context.chainAccount.derivation.path !==
            identity.context.chainAccount.derivation.path)) ||
      current.context.generationId !== identity.context.generationId
    )
      throw new Error('Active Wallet Account changed before confidential signing')
    return current.context
  }

  async resolveIdentity(chainId: ChainId): Promise<ConfidentialSigningIdentity> {
    if (parseChainId(chainId).namespace === 'near') return this.resolveNearIdentity(chainId)
    return this.resolveEvmIdentity(chainId)
  }

  async nearShieldLoginKind(chainId: ChainId): Promise<ShieldLoginKind | null> {
    const near = this.nearChain
    if (!near || near.chainId !== chainId) return null
    const context = await near.loadContext(chainId)
    if (!context) return null
    return this.shieldLoginKind(context, context.accountIndex)
  }

  private async shieldLoginKind(
    context: ActiveEvmPortfolioContext,
    accountIndex: number
  ): Promise<ShieldLoginKind> {
    const chainId = context.chainAccount.scope.chainId
    const nearAccountId =
      context.chainAccount.identity.kind === 'account-identifier'
        ? context.chainAccount.identity.value
        : null
    const nearChainId = nearAccessKeyChainId(chainId)
    const facts =
      nearAccountId && nearChainId
        ? await loadNearMessageKeyFacts({
            walletId: context.chainAccount.scope.keyDomainId,
            accountId: context.chainAccount.scope.accountId,
            chainId: nearChainId,
            nearAccountId
          }).catch(() => null)
        : null
    return resolveShieldLoginKind({ walletSource: context.keyDomainSource, accountIndex }, facts)
  }

  private async resolveEvmIdentity(chainId: ChainId): Promise<ConfidentialSigningIdentity> {
    const context = await this.loadContext(chainId)
    if (!context || !supportsEvmConfidentialShield(context.keyDomainSource)) {
      throw new Error('Confidential funding requires a supported active EVM Account')
    }
    const binding = parseEvmAccountBinding(context.chainAccount, chainId)
    const privateIdentity = await resolveIdentity(context, 'private', this.evm.readers)
    const privateAddress = privateIdentity?.identity.value
    const enabled = getEvmExecutionCapabilities(context.keyDomainSource, {
      network: DEFAULT_NETWORK,
      mode: 'private',
      bound: Boolean(privateAddress)
    }).transaction
    return Object.freeze({
      kind: 'evm' as const,
      context,
      address: binding.address.toLowerCase(),
      addressIndex: binding.addressIndex,
      ...(enabled && privateAddress ? { peaAddress: privateAddress } : {})
    })
  }

  async assertNamedAccountSigningKey(): Promise<void> {
    const near = this.nearChain
    if (!near) return
    const context = await near.loadContext(near.chainId)
    if (!context || context.chainAccount.identity.kind !== 'account-identifier') return
    await assertNearNamedAccountSigningKey({
      rpc: near.rpc,
      accountId: context.chainAccount.identity.value,
      publicKey: context.publicKey
    })
  }

  async signMessage(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly chainId: ChainId
    readonly payload: string
    readonly expiresAt?: number
    readonly hardwareReview?: ConfidentialHardwareMessageReview
    readonly clusterTransfer?: LedgerClusterTransfer
  }): Promise<ConfidentialSignedPayload> {
    if (parseChainId(input.chainId).namespace === 'near') return this.signNearMessage(input)
    const signature = await this.signPersonalMessage(input)
    return Object.freeze({
      standard: 'erc191',
      payload: input.payload,
      signature: encodeSignature(signature)
    })
  }

  async signPersonalMessage(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly chainId: ChainId
    readonly payload: string
    readonly expiresAt?: number
    readonly hardwareReview?: ConfidentialHardwareMessageReview
    readonly clusterTransfer?: LedgerClusterTransfer
  }): Promise<Uint8Array> {
    const { identity, chainId, hardwareReview } = input
    const validate = async () => {
      await hardwareReview?.validate()
      await this.assertCurrentIdentity(identity, chainId)
    }
    await validate()
    const request = {
      mode: 'main' as const,
      chainId,
      address: identity.address,
      message: new TextEncoder().encode(input.payload),
      expiresAt: input.expiresAt,
      purpose: hardwareReview?.purpose,
      clusterTransfer: input.clusterTransfer
    }
    const review = await this.evm.messages.prepare(request)
    try {
      if (
        review.scope.keyDomainId !== identity.context.chainAccount.scope.keyDomainId ||
        review.scope.accountId !== identity.context.chainAccount.scope.accountId ||
        review.generationId !== identity.context.generationId ||
        review.summary.review.level === 'blocked'
      )
        throw new Error('Confidential signing request cannot be approved')
      return parseSignature(await this.evm.messages.confirm(request, review, validate))
    } catch (error) {
      await this.evm.messages.cancel(review).catch(() => {})
      throw error
    }
  }

  private async resolveNearIdentity(chainId: ChainId): Promise<ConfidentialSigningIdentity> {
    const near = this.nearChain
    if (!near || near.chainId !== chainId) {
      throw new Error('Confidential NEAR signing chain is unavailable')
    }
    const context = await near.loadContext(chainId)
    if (!context || context.chainAccount.identity.kind !== 'account-identifier') {
      throw new Error('Confidential funding requires an active NEAR Account')
    }
    const address = parseNearAccountId(context.chainAccount.identity.value)
    const accountIndex = context.accountIndex
    if (!Number.isSafeInteger(accountIndex) || accountIndex < 0) {
      throw new Error('Confidential funding requires an active NEAR Account')
    }
    const loginKind = await this.shieldLoginKind(context, accountIndex)
    if (loginKind === 'near-key-unsupported') {
      throw new Error('Add an Ed25519 key to use this feature.')
    }
    const kind = nearPrivateIdentityKind(context.keyDomainSource, accountIndex)
    if (
      kind === 'unavailable' &&
      loginKind !== 'near' &&
      !nearFundingSource(context.keyDomainSource, accountIndex)
    )
      throw new Error('NEAR private execution is unavailable')
    const pea =
      kind === 'unavailable'
        ? null
        : await near.client
            .deriveNearPea(context.chainAccount.scope.keyDomainId, accountIndex)
            .catch(error => {
              if (kind === 'bound') return null
              throw error
            })
    if (!pea)
      return Object.freeze({ kind: 'near' as const, context, address, addressIndex: accountIndex })
    if (pea.address === address) {
      throw new Error('Confidential address must differ from the NEAR account')
    }
    return Object.freeze({
      kind: 'near' as const,
      context,
      address,
      addressIndex: accountIndex,
      peaAddress: pea.address
    })
  }

  private async signNearMessage(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly chainId: ChainId
    readonly payload: string
    readonly hardwareReview?: ConfidentialHardwareMessageReview
    readonly clusterTransfer?: LedgerClusterTransfer
  }): Promise<ConfidentialSignedPayload> {
    const near = this.nearChain
    if (!near) throw new Error('Confidential NEAR signing chain is unavailable')
    return this.runActiveOperation(async () => {
      const current = await this.resolveIdentity(input.chainId)
      const loginKind = await this.shieldLoginKind(current.context, current.addressIndex)
      if (loginKind === 'near-key-unsupported') {
        throw new Error('Add an Ed25519 key to use this feature.')
      }
      await this.assertNamedAccountSigningKey()
      if (
        current.kind !== 'near' ||
        current.context.chainAccount.scope.keyDomainId !==
          input.identity.context.chainAccount.scope.keyDomainId ||
        current.context.chainAccount.scope.accountId !==
          input.identity.context.chainAccount.scope.accountId ||
        !sameConfidentialAddress(current.address, input.identity.address) ||
        !confidentialPeasMatch(current, input.identity) ||
        current.addressIndex !== input.identity.addressIndex
      ) {
        throw new Error('Active Wallet Account changed before confidential signing')
      }
      const envelope = parseNep413SigningPayload(input.payload)
      const nonce = [...base64ToBytes(envelope.nonce)]
      if (nonce.length !== 32) throw new Error('NEAR confidential message nonce is invalid')
      const prepared = await near.client.prepare(
        input.identity.context.chainAccount.scope.keyDomainId,
        {
          kind: 'near-nep413-message',
          chainId: input.chainId,
          accountIndex: input.identity.addressIndex,
          request: Object.freeze({
            chainId: input.chainId,
            accountIndex: input.identity.addressIndex,
            accountId: input.identity.address,
            message: envelope.message,
            recipient: envelope.recipient,
            nonce,
            callbackUrl: null,
            state: null
          })
        }
      )
      let consumed = false
      try {
        if (prepared.operation !== 'message' || prepared.expiresAt <= Date.now()) {
          throw new Error('Confidential signing request cannot be approved')
        }
        await input.hardwareReview?.validate()
        const result = await near.client.confirm(
          input.identity.context.chainAccount.scope.keyDomainId,
          prepared.commandId,
          undefined,
          input.hardwareReview ? { validate: input.hardwareReview.validate } : undefined,
          undefined,
          undefined,
          input.hardwareReview?.purpose,
          input.clusterTransfer
        )
        consumed = true
        if (
          result.kind !== 'signature' ||
          result.signature.encoding !== 'base64' ||
          result.address !== input.identity.address ||
          !result.publicKey
        ) {
          throw new Error('NEAR confidential signature payload is not a NEP-413 signature')
        }
        const signatureBytes = base64ToBytes(result.signature.value)
        if (signatureBytes.length !== 64) {
          throw new Error('NEAR confidential signature payload is not a NEP-413 signature')
        }
        const publicKey = result.publicKey.startsWith('ed25519:')
          ? result.publicKey
          : `ed25519:${result.publicKey}`
        await this.ensureNearIntentsPublicKey(input.identity, publicKey)
        return Object.freeze({
          standard: 'nep413' as const,
          payload: Object.freeze({
            recipient: envelope.recipient,
            nonce: envelope.nonce,
            message: envelope.message
          }),
          public_key: publicKey,
          signature: `ed25519:${encodeBase58(signatureBytes)}`
        })
      } finally {
        if (!consumed) {
          await near.client
            .cancel(input.identity.context.chainAccount.scope.keyDomainId, prepared.commandId)
            .catch(() => {})
        }
      }
    })
  }

  /**
   * Hardware order-status proofs stay raw base64. Intent submit uses
   * ed25519:<base58> and may register the key; this read does neither.
   * The recipient comes from the status challenge, not intents.near.
   */
  async signNearOrderStatus(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly chainId: ChainId
    readonly accountId?: string
    readonly message: string
    readonly recipient: string
    readonly nonce: Uint8Array
    readonly expiresAt: number
    readonly validate?: () => Promise<void>
  }): Promise<{ accountId: string; publicKey: string; signature: string }> {
    const near = this.nearChain
    if (!near) throw new Error('Confidential NEAR signing chain is unavailable')
    const accountId = input.accountId ?? input.identity.address
    const signingPea =
      input.identity.peaAddress !== undefined &&
      accountId === input.identity.peaAddress &&
      accountId !== input.identity.address
    if (
      input.identity.kind !== 'near' ||
      (accountId !== input.identity.address && !signingPea) ||
      input.message.length === 0 ||
      input.message.length > 512 ||
      !/^[a-z0-9._-]{2,64}$/.test(input.recipient) ||
      input.nonce.length !== 32 ||
      !Number.isSafeInteger(input.expiresAt)
    ) {
      throw new Error('Confidential order status challenge is invalid')
    }
    return this.runActiveOperation(async () => {
      await this.assertCurrentIdentity(input.identity, input.chainId)
      if (Date.now() >= input.expiresAt) {
        throw new Error('Confidential order status challenge expired')
      }
      const prepared = await near.client.prepare(
        input.identity.context.chainAccount.scope.keyDomainId,
        {
          kind: signingPea ? 'pea-near-message' : 'near-nep413-message',
          chainId: input.chainId,
          accountIndex: input.identity.addressIndex,
          request: Object.freeze({
            chainId: input.chainId,
            accountIndex: input.identity.addressIndex,
            accountId,
            message: input.message,
            recipient: input.recipient,
            nonce: Array.from(input.nonce),
            callbackUrl: null,
            state: null
          })
        }
      )
      let consumed = false
      try {
        const summary = prepared.summary
        if (
          prepared.operation !== 'message' ||
          Date.now() >= Math.min(input.expiresAt, prepared.expiresAt) ||
          summary.schema !== 'near.nep413-message.v1' ||
          summary.review.level === 'blocked'
        ) {
          throw new Error('Confidential order status challenge cannot be signed')
        }
        if (
          summary.fields.signerId !== accountId ||
          summary.fields.recipient !== input.recipient ||
          summary.fields.nonceBase64 !== bytesToBase64(input.nonce) ||
          summary.fields.message.encoding !== 'utf8' ||
          summary.fields.message.value !== input.message
        ) {
          throw new Error('Confidential order status challenge cannot be signed')
        }
        await input.validate?.()
        if (Date.now() >= Math.min(input.expiresAt, prepared.expiresAt)) {
          throw new Error('Confidential order status challenge expired')
        }
        const result = await near.client.confirm(
          input.identity.context.chainAccount.scope.keyDomainId,
          prepared.commandId,
          undefined,
          undefined,
          undefined,
          undefined,
          'confidential-order-status'
        )
        consumed = true
        if (
          result.kind !== 'signature' ||
          result.signature.encoding !== 'base64' ||
          result.address !== accountId ||
          !result.publicKey
        ) {
          throw new Error('Confidential order status signature is invalid')
        }
        const signatureBytes = base64ToBytes(result.signature.value)
        if (signatureBytes.length !== 64) {
          throw new Error('Confidential order status signature is invalid')
        }
        return {
          accountId,
          publicKey: result.publicKey,
          signature: result.signature.value
        }
      } finally {
        if (!consumed) {
          await near.client
            .cancel(input.identity.context.chainAccount.scope.keyDomainId, prepared.commandId)
            .catch(() => {})
        }
      }
    })
  }

  private async ensureNearIntentsPublicKey(
    identity: ConfidentialSigningIdentity,
    publicKey: string
  ): Promise<void> {
    // An implicit account's public key is the account id. Named accounts register once.
    if (/^[0-9a-f]{64}$/i.test(identity.address)) return
    const near = this.nearChain
    const context = identity.context
    if (!near || !('publicKey' in context) || typeof context.publicKey !== 'string') {
      throw new Error('Confidential NEAR signing chain is unavailable')
    }
    if (await this.nearHasPublicKey(identity.address, publicKey)) return
    const accessKey = await near.rpc.getAccessKey(identity.address, context.publicKey)
    if (!accessKey) {
      throw new Error('The derived NEAR access key is not registered on the sender account')
    }
    const nonce = BigInt(accessKey.nonce) + 1n
    const prepared = await near.client.prepare(identity.context.chainAccount.scope.keyDomainId, {
      kind: 'near-transaction',
      chainId: near.chainId,
      accountIndex: identity.addressIndex,
      transaction: {
        chainId: near.chainId,
        accountIndex: identity.addressIndex,
        signerId: identity.address,
        receiverId: INTENTS_CONTRACT,
        nonce: nonce.toString(),
        blockHash: accessKey.blockHash,
        actions: [
          {
            type: 'functionCall',
            methodName: 'add_public_key',
            args: encodeNearFunctionArgs({ public_key: publicKey }),
            gas: ADD_PUBLIC_KEY_GAS,
            depositYocto: '1'
          }
        ]
      }
    })
    let consumed = false
    try {
      const signed = await near.client.confirm(
        identity.context.chainAccount.scope.keyDomainId,
        prepared.commandId
      )
      consumed = true
      if (signed.kind !== 'signed-payload' || signed.payload.encoding !== 'base64') {
        throw new Error('NEAR add_public_key signature is invalid')
      }
      const committed = await nearTransactionNetworkAdapter.broadcastAndWait(
        near.rpc,
        signed.payload.value
      )
      const status = committed.status
      if (!isRecord(status) || 'Failure' in status || typeof status.SuccessValue !== 'string') {
        throw new Error('NEAR add_public_key transaction failed')
      }
    } finally {
      if (!consumed) {
        await near.client
          .cancel(identity.context.chainAccount.scope.keyDomainId, prepared.commandId)
          .catch(() => {})
      }
    }
    const deadline = Date.now() + INTENTS_PUBLIC_KEY_WAIT_MS
    while (!(await this.nearHasPublicKey(identity.address, publicKey))) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        throw new Error('NEAR Intents public key was not registered')
      }
      await waitForDelayOrAbort(Math.min(INTENTS_PUBLIC_KEY_POLL_MS, remaining))
    }
  }

  private async nearHasPublicKey(accountId: string, publicKey: string): Promise<boolean> {
    const near = this.nearChain
    if (!near) throw new Error('Confidential NEAR signing chain is unavailable')
    const value = await near.rpc.viewFunction(INTENTS_CONTRACT, 'has_public_key', {
      account_id: accountId,
      public_key: publicKey
    })
    if (typeof value !== 'boolean') {
      throw new Error('NEAR Intents public key query is invalid')
    }
    return value
  }

  private transactionRequest(
    identity: ConfidentialSigningIdentity,
    prepared: PreparedEvmTransfer,
    sourceDomain?: 'public' | 'private'
  ) {
    return {
      prepared,
      mode: assertDepositSource(identity, prepared, sourceDomain),
      validate: () => this.assertCurrentIdentity(identity, prepared.chainId)
    }
  }

  async prepareTransaction(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly prepared: PreparedEvmTransfer
    readonly sourceDomain?: 'public' | 'private'
  }) {
    return this.evm.transactions.prepare(
      this.transactionRequest(input.identity, input.prepared, input.sourceDomain)
    )
  }

  async confirmTransaction(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly commandId: string
    readonly payloadFingerprint?: string
    readonly preparedTransfer: unknown
    readonly sourceDomain?: 'public' | 'private'
    readonly expiresAt?: number
  }) {
    if (!input.payloadFingerprint || input.expiresAt === undefined) {
      throw new Error('Confidential deposit review is unavailable')
    }
    const prepared = parsePreparedEvmTransfer(input.preparedTransfer)
    const signed = await this.evm.transactions.confirm({
      ...this.transactionRequest(input.identity, prepared, input.sourceDomain),
      commandId: input.commandId,
      payloadFingerprint: input.payloadFingerprint,
      expiresAt: input.expiresAt
    })
    return Object.freeze({ prepared, ...signed })
  }

  async cancelTransaction(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly commandId: string
  }): Promise<void> {
    await this.evm.transactions.cancel(input.identity.context, input.commandId, () =>
      this.assertCurrentIdentity(input.identity, input.identity.context.chainAccount.scope.chainId)
    )
  }
}

function sameConfidentialAddress(left: string, right: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(left) && /^0x[0-9a-fA-F]{40}$/.test(right)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function sameOptionalConfidentialPea(left?: string, right?: string): boolean {
  if (!left && !right) return true
  if (!left || !right) return false
  return sameConfidentialAddress(left, right)
}

function confidentialPeasMatch(
  current: ConfidentialSigningIdentity,
  requested: ConfidentialSigningIdentity
): boolean {
  if (
    nearPrivateIdentityKind(current.context.keyDomainSource, current.addressIndex) !== 'derived'
  ) {
    return sameOptionalConfidentialPea(current.peaAddress, requested.peaAddress)
  }
  return sameConfidentialAddress(requireConfidentialPea(current), requireConfidentialPea(requested))
}

function parseNep413SigningPayload(payload: string): {
  message: string
  recipient: 'intents.near' | 'intents.far'
  nonce: string
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    parsed = null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('NEAR confidential message payload must include message, recipient, and nonce')
  }
  const record = parsed as Record<string, unknown>
  const recipient =
    record.recipient === 'intents.near' || record.recipient === 'intents.far'
      ? record.recipient
      : null
  if (typeof record.message !== 'string' || !recipient || typeof record.nonce !== 'string') {
    throw new Error('NEAR confidential message payload must include message, recipient, and nonce')
  }
  return { message: record.message, recipient, nonce: record.nonce }
}
