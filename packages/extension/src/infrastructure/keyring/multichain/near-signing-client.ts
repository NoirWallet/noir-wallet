import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import type { KeyDomainId } from '@/core/keyring/domain'
import { parseSigningSummary } from '@/core/keyring/domain'
import {
  type KeyringCommandBinding,
  type KeyringCommandPayload,
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningExecution,
  type SigningCommandId,
  type SigningResult
} from '@/core/keyring/ports'
import {
  NEAR_ML_DSA_65_SIGNATURE_BYTES,
  nearImplicitAccountIdFromPublicKey,
  nearTransferSigningWallet,
  readStoredNearImplicitAddress,
  parseNearAccountId,
  parseNearAnyPublicKey,
  parseNearBase58,
  parseNearPublicKey
} from '@/core/chains/near'
import {
  parseNearAccessKeyChainId,
  resolveNearSigner,
  type NearAccessKeySigner,
  type NearResolvedSigner
} from '@/core/chains/near/access-keys'
import { assertNearMlDsaFullAccessKey } from '@/core/keyring/domain/signing-summary-validation-near'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import {
  indexedDbNearAttachedKeySlotStore,
  nearAttachedKeySlotId,
  type NearAttachedKeySlotRecord
} from '@/infrastructure/keyring/near-attached-keys'
import { parseChainId } from '@/core/chains/registry'
import type { LedgerConfidentialSigningPurpose } from '@/core/keyring/protocol/ledger-signing'
import { ed25519 } from '@noble/curves/ed25519'
import * as utils from 'near-api-js/lib/utils/index.js'
import { base64ToBytes } from '@/lib/bytes'
import type { LedgerNearSigningRequest, LedgerNearSigningResponse } from '@/lib/ledger/near'
import {
  buildLedgerNearMessage,
  buildLedgerNearTransaction,
  ledgerNearSignedTransaction
} from './ledger-near-summary'
import { sha256, decodeBase64 } from './signing-adapter-common'
import { reportLedgerInlineFailure } from '@/lib/ledger-inline-tab'
import {
  sameLedgerAccount,
  type LedgerSigningAccountBinding,
  type LedgerSigningBridge,
  type LedgerSigningResume
} from './ledger-signing-bridge'
import type {
  NearAttachedKeySigningMaterial,
  NearSigningPreparePayload
} from './signing-adapter-near'
import {
  assertExactKeys,
  parseRawNearPeaAccount,
  readBoolean,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString
} from './raw-wallet-engine'
import {
  BackgroundMultichainTransport,
  type BackgroundMultichainForwarder
} from './background-transport'

const MAXIMUM_SIGNED_TRANSACTION_BYTES = 4 * 1024 * 1024

export type NearTransactionSigningPreparePayload = Extract<
  NearSigningPreparePayload,
  { readonly kind: 'near-transaction' }
>

export type NearMessageSigningPreparePayload = Extract<
  NearSigningPreparePayload,
  { readonly kind: 'near-nep413-message' }
>

export interface NearPeaAccount {
  readonly address: string
  readonly publicKey: string
  readonly curve: 'ed25519'
  readonly derivationScheme: 'pea_v2'
  readonly parent: Readonly<{ readonly accountIndex: number }>
}

function nearSigningOperation(kind: NearSigningPreparePayload['kind']): 'transaction' | 'message' {
  return kind === 'near-transaction' || kind === 'pea-near-transaction' ? 'transaction' : 'message'
}

export interface NearSigningCredentialBindingProvider {
  readonly getCredentialBinding: (
    keyDomainId: string
  ) => Promise<Extract<KeyringCommandBinding, { readonly kind: 'credential' }>>
  readonly getProvisioningPassword?: () => Promise<string>
}

export interface NearMlDsaAccessKeySnapshot {
  readonly publicKey: string
  readonly permission: { readonly kind: string }
}

export interface NearStoredSigner {
  readonly resolved: NearResolvedSigner
  readonly walletKind: 'software' | 'hardware' | 'private-key'
  readonly accountId?: string
  readonly credentialGenerationId?: string
  readonly credentialRef?: string
}

export interface NearAttachedKeySlotRequest {
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
  readonly credentialGenerationId?: string
  readonly credentialRef?: string
}

export interface NearMultichainSigningClientOptions {
  readonly credentials: NearSigningCredentialBindingProvider
  readonly ledger?: LedgerSigningBridge<LedgerNearSigningRequest, LedgerNearSigningResponse>
  readonly forward?: BackgroundMultichainForwarder
  readonly now?: () => number
  readonly createCommandId?: () => string
  readonly readAccessKey?: (
    accountId: string,
    publicKey: string,
    signal?: AbortSignal
  ) => Promise<NearMlDsaAccessKeySnapshot>
  readonly resolveSigner?: (input: {
    readonly keyDomainId: string
    readonly chainId: string
    readonly accountIndex: number
  }) => Promise<NearStoredSigner | null>
  readonly loadAttachedKey?: (
    input: NearAttachedKeySlotRequest
  ) => Promise<NearAttachedKeySlotRecord | null>
  readonly readUnlockPassword?: () => Promise<string>
}

export function nearSigningAccountIndex(
  signer: NearAccessKeySigner,
  walletAccountIndex: number,
  walletKind: 'software' | 'hardware' | 'private-key'
): number {
  if (signer.kind === 'attached-key') return 0
  if (signer.kind === 'wallet-seed') return signer.accountIndex
  if (walletKind === 'private-key') return 0
  return walletAccountIndex
}

export function readNearFullAccessKey(
  read: (
    accountId: string,
    publicKey: string,
    signal?: AbortSignal
  ) => Promise<NearMlDsaAccessKeySnapshot | null>
): NonNullable<NearMultichainSigningClientOptions['readAccessKey']> {
  return async (accountId, publicKey, signal) => {
    const accessKey = await read(accountId, publicKey, signal)
    if (!accessKey) throw new Error('NEAR ML-DSA access key is not registered')
    return accessKey
  }
}

function parseCanonicalBase64(value: unknown, label: string): string {
  const parsed = readString(value, label, Math.ceil((MAXIMUM_SIGNED_TRANSACTION_BYTES * 4) / 3) + 4)
  const padding = parsed.endsWith('==') ? 2 : parsed.endsWith('=') ? 1 : 0
  const decodedBytes = parsed.length % 4 === 0 ? (parsed.length / 4) * 3 - padding : -1
  if (
    decodedBytes <= 0 ||
    decodedBytes > MAXIMUM_SIGNED_TRANSACTION_BYTES ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(parsed)
  ) {
    throw new Error(`${label} must be bounded canonical base64`)
  }
  let binary: string
  try {
    binary = atob(parsed)
  } catch {
    throw new Error(`${label} must be bounded canonical base64`)
  }
  if (binary.length !== decodedBytes || btoa(binary) !== parsed) {
    throw new Error(`${label} must be bounded canonical base64`)
  }
  return parsed
}

function parsePreparedNearSigning(
  value: unknown,
  payload: NearSigningPreparePayload
): PreparedSigningCommand {
  const record = readRecord(value, 'Prepared NEAR signing command')
  assertExactKeys(
    record,
    [
      'commandId',
      'chainId',
      'operation',
      'summary',
      'payloadFingerprint',
      'execution',
      'expiresAt'
    ],
    [],
    'Prepared NEAR signing command'
  )
  if (record.chainId !== payload.chainId) {
    throw new Error('Prepared NEAR signing chain does not match the request')
  }
  const operation = nearSigningOperation(payload.kind)
  readLiteral(record.operation, [operation], 'NEAR signing operation')
  const fingerprint = readRecord(record.payloadFingerprint, 'NEAR signing payload fingerprint')
  assertExactKeys(fingerprint, ['algorithm', 'digestHex'], [], 'NEAR signing fingerprint')
  const digestHex = readString(fingerprint.digestHex, 'NEAR signing fingerprint digest', 64)
  if (!/^[0-9a-f]{64}$/.test(digestHex)) {
    throw new Error('NEAR signing fingerprint must be canonical lowercase hex')
  }
  const execution = readRecord(record.execution, 'NEAR signing execution')
  assertExactKeys(execution, ['kind'], [], 'NEAR signing execution')
  readLiteral(execution.kind, ['internal'], 'NEAR signing execution kind')
  return Object.freeze({
    commandId: parseSigningCommandId(readString(record.commandId, 'NEAR signing command ID', 128)),
    chainId: payload.chainId,
    operation,
    summary: parseSigningSummary(record.summary, {
      family: 'near',
      chainId: payload.chainId,
      operation
    }),
    payloadFingerprint: Object.freeze({
      algorithm: readLiteral(fingerprint.algorithm, ['sha256'], 'fingerprint algorithm'),
      digestHex
    }),
    execution: Object.freeze({ kind: 'internal' as const }),
    expiresAt: readSafeInteger(record.expiresAt, 'NEAR signing expiry', Number.MAX_SAFE_INTEGER)
  })
}

function parseSignedNearTransaction(value: unknown): SigningResult {
  const record = readRecord(value, 'Signed NEAR transaction')
  assertExactKeys(record, ['kind', 'payload', 'transactionId'], [], 'Signed NEAR transaction')
  readLiteral(record.kind, ['signed-payload'], 'signed NEAR result kind')
  const payload = readRecord(record.payload, 'Signed NEAR transaction payload')
  assertExactKeys(payload, ['encoding', 'value'], [], 'Signed NEAR transaction payload')
  readLiteral(payload.encoding, ['base64'], 'signed NEAR payload encoding')
  const signedTransaction = parseCanonicalBase64(payload.value, 'signed NEAR transaction')
  const transactionId = parseNearBase58(record.transactionId, 32, 'NEAR transaction hash')
  return Object.freeze({
    kind: 'signed-payload' as const,
    payload: Object.freeze({ encoding: 'base64' as const, value: signedTransaction }),
    transactionId
  })
}

function parseSignedNearMessage(value: unknown): SigningResult {
  const record = readRecord(value, 'Signed NEAR message')
  assertExactKeys(record, ['kind', 'signature', 'publicKey', 'address'], [], 'Signed NEAR message')
  readLiteral(record.kind, ['signature'], 'signed NEAR result kind')
  const signature = readRecord(record.signature, 'Signed NEAR message signature')
  assertExactKeys(signature, ['encoding', 'value'], [], 'Signed NEAR message signature')
  readLiteral(signature.encoding, ['base64'], 'signed NEAR message signature encoding')
  const signatureValue = parseCanonicalBase64(signature.value, 'signed NEAR message signature')
  const publicKey = readSignedNearMessagePublicKey(record.publicKey)
  const signatureBytes = atob(signatureValue).length
  if (
    signatureBytes !== (publicKey.startsWith('ml-dsa-65:') ? NEAR_ML_DSA_65_SIGNATURE_BYTES : 64)
  ) {
    throw new Error('Signed NEAR message signature has the wrong length')
  }
  return Object.freeze({
    kind: 'signature' as const,
    signature: Object.freeze({ encoding: 'base64' as const, value: signatureValue }),
    publicKey,
    address: parseNearAccountId(record.address, 'Signed NEAR message account ID')
  })
}

function readSignedNearMessagePublicKey(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Signed NEAR message public key is invalid')
  if (value.startsWith('ml-dsa-65:')) {
    const key = parseNearAnyPublicKey(value)
    if (key.scheme !== 'ml-dsa-65') throw new Error('Signed NEAR message public key is invalid')
    return key.publicKey
  }
  return parseNearPublicKey(value, 'Signed NEAR message public key')
}

function parseSignedNearResult(value: unknown): SigningResult {
  const record = readRecord(value, 'Signed NEAR result')
  return record.kind === 'signature'
    ? parseSignedNearMessage(value)
    : parseSignedNearTransaction(value)
}

function parseCancelledSigning(value: unknown): boolean {
  const record = readRecord(value, 'Cancelled NEAR signing command')
  assertExactKeys(record, ['cancelled'], [], 'Cancelled NEAR signing command')
  return readBoolean(record.cancelled, 'cancelled NEAR signing state')
}

export class NearMultichainSigningClient {
  private readonly commandClient: MultichainCommandClient
  private readonly confirming = new Set<SigningCommandId>()
  private readonly ledgerPending = new Map<
    SigningCommandId,
    {
      readonly keyDomainId: KeyDomainId
      readonly accountIndex: number
      readonly account: LedgerSigningAccountBinding
      readonly request: LedgerNearSigningRequest
      readonly prepared: PreparedSigningCommand
    }
  >()

  constructor(private readonly options: NearMultichainSigningClientOptions) {
    this.commandClient = new MultichainCommandClient(
      new BackgroundMultichainTransport(options.forward),
      {
        defaultTimeoutMs: 120_000,
        maxTimeoutMs: 120_000,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.createCommandId === undefined
          ? {}
          : { createCommandId: options.createCommandId })
      }
    )
  }

  async deriveNearPea(
    keyDomainId: KeyDomainId,
    accountIndex: number,
    signal?: AbortSignal
  ): Promise<NearPeaAccount> {
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    return this.commandClient.execute(
      {
        operation: 'account.derive-public',
        binding,
        payload: { family: 'near-pea', accountIndex },
        signal
      },
      value => {
        const account = parseRawNearPeaAccount(value, accountIndex)
        return Object.freeze({
          address: account.address,
          publicKey: account.publicKey,
          curve: account.curve,
          derivationScheme: account.derivationScheme,
          parent: account.parent
        })
      }
    )
  }

  async prepare(
    keyDomainId: KeyDomainId,
    payload: NearSigningPreparePayload,
    signal?: AbortSignal
  ): Promise<PreparedSigningCommand> {
    const located = await this.locateSigner(keyDomainId, payload)
    const hardwareAccount =
      located?.resolved.signer.kind === 'hardware' &&
      located.resolved.signer.vendor === 'ledger' &&
      located.resolved.scheme === 'ed25519'
        ? Object.freeze({
            accountId: located.resolved.publicKey,
            path: located.resolved.signer.derivationPath,
            publicKey: located.resolved.publicKey,
            address: nearImplicitAccountIdFromPublicKey(located.resolved.publicKey)
          })
        : null
    if (
      hardwareAccount &&
      !this.options.ledger &&
      (payload.kind === 'near-transaction' || payload.kind === 'near-nep413-message')
    ) {
      throw new Error('Ledger NEAR signing is unavailable')
    }
    if (
      located?.resolved.signer.kind !== 'attached-key' &&
      this.options.ledger &&
      (payload.kind === 'near-transaction' || payload.kind === 'near-nep413-message')
    ) {
      const account =
        hardwareAccount ??
        (await this.options.ledger.resolveAccount(
          keyDomainId,
          payload.chainId,
          payload.accountIndex
        ))
      if (account) {
        const built =
          payload.kind === 'near-transaction'
            ? await buildLedgerNearTransaction(payload, account.publicKey, account.address)
            : await buildLedgerNearMessage(payload, account.publicKey, account.address)
        const digestHex =
          payload.kind === 'near-transaction'
            ? await sha256(new TextEncoder().encode(JSON.stringify(payload.transaction)))
            : await sha256(decodeBase64(built.payloadBase64))
        const commandId = parseSigningCommandId(
          this.options.createCommandId?.() ?? crypto.randomUUID()
        )
        const request: LedgerNearSigningRequest = {
          kind: payload.kind,
          chainId: payload.chainId as LedgerNearSigningRequest['chainId'],
          path: account.path,
          payloadBase64: built.payloadBase64,
          expectedPublicKey: account.publicKey
        }
        const prepared: PreparedSigningCommand = Object.freeze({
          commandId,
          chainId: payload.chainId,
          operation: payload.kind === 'near-transaction' ? 'transaction' : 'message',
          summary: built.summary,
          payloadFingerprint: { algorithm: 'sha256' as const, digestHex },
          execution: {
            kind: 'external' as const,
            request: { encoding: 'base64' as const, value: built.payloadBase64 }
          },
          expiresAt: (this.options.now?.() ?? Date.now()) + 120_000
        })
        this.ledgerPending.set(commandId, {
          keyDomainId,
          accountIndex: payload.accountIndex,
          account,
          request,
          prepared
        })
        return prepared
      }
    }
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    const signingPayload = await this.dispatchNearSigner(
      keyDomainId,
      payload,
      located,
      binding.credentialGenerationId,
      signal
    )
    return this.commandClient.execute(
      {
        operation: 'signing.prepare',
        binding,
        payload: signingPayload as unknown as KeyringCommandPayload,
        signal
      },
      value => parsePreparedNearSigning(value, signingPayload)
    )
  }

  private locateSigner(
    keyDomainId: KeyDomainId,
    payload: NearSigningPreparePayload
  ): Promise<NearStoredSigner | null> {
    if (payload.kind !== 'near-transaction' && payload.kind !== 'near-nep413-message') {
      return Promise.resolve(null)
    }
    if (this.options.resolveSigner === undefined) {
      return locateStoredNearSigner({
        keyDomainId,
        chainId: payload.chainId,
        accountIndex: payload.accountIndex
      })
    }
    return this.options.resolveSigner({
      keyDomainId,
      chainId: payload.chainId,
      accountIndex: payload.accountIndex
    })
  }

  private async dispatchNearSigner(
    keyDomainId: KeyDomainId,
    payload: NearSigningPreparePayload,
    located: NearStoredSigner | null,
    credentialGenerationId: string,
    signal?: AbortSignal
  ): Promise<NearSigningPreparePayload> {
    if (payload.kind !== 'near-transaction' && payload.kind !== 'near-nep413-message') {
      return payload
    }
    const attached = located?.resolved.signer.kind === 'attached-key'
    if (!located || (located.resolved.scheme === 'ed25519' && !attached)) return payload
    if (located.resolved.scheme === 'ml-dsa-65') {
      if (!this.options.readAccessKey) {
        throw new Error('NEAR ML-DSA access key check is unavailable')
      }
      const nearAccountId = nearPayloadAccountId(payload)
      const accessKey = await this.options.readAccessKey(
        nearAccountId,
        located.resolved.publicKey,
        signal
      )
      assertNearMlDsaFullAccessKey({
        primaryPublicKey: located.resolved.publicKey,
        accessKeyPublicKey: accessKey.publicKey,
        permissionKind: accessKey.permission.kind
      })
    }
    const accountIndex = nearSigningAccountIndex(
      located.resolved.signer,
      payload.accountIndex,
      located.walletKind
    )
    const attachedKey = attached
      ? await this.readAttachedSigningMaterial(keyDomainId, located, credentialGenerationId)
      : undefined
    if (payload.kind === 'near-transaction') {
      const transaction =
        payload.transaction.accountIndex === accountIndex
          ? payload.transaction
          : { ...payload.transaction, accountIndex }
      return {
        kind: payload.kind,
        chainId: payload.chainId,
        accountIndex,
        transaction,
        ...(located.resolved.scheme === 'ml-dsa-65'
          ? {
              scheme: 'ml-dsa-65' as const,
              signingPublicKey: located.resolved.publicKey
            }
          : {}),
        ...(attachedKey === undefined ? {} : { attachedKey })
      }
    }
    const request =
      payload.request.accountIndex === accountIndex
        ? payload.request
        : { ...payload.request, accountIndex }
    return {
      kind: payload.kind,
      chainId: payload.chainId,
      accountIndex,
      request,
      ...(located.resolved.scheme === 'ml-dsa-65'
        ? {
            scheme: 'ml-dsa-65' as const,
            signingPublicKey: located.resolved.publicKey
          }
        : {}),
      ...(attachedKey === undefined ? {} : { attachedKey })
    }
  }

  private async readAttachedSigningMaterial(
    keyDomainId: KeyDomainId,
    located: NearStoredSigner,
    credentialGenerationId: string
  ): Promise<NearAttachedKeySigningMaterial> {
    const signer = located.resolved.signer
    if (signer.kind !== 'attached-key' || located.accountId === undefined) {
      throw new Error('NEAR attached key account is missing')
    }
    const loadAttachedKey = this.options.loadAttachedKey ?? defaultLoadNearAttachedKey
    const record = await loadAttachedKey({
      keyDomainId,
      accountId: located.accountId,
      attachmentId: signer.attachmentId,
      credentialGenerationId: located.credentialGenerationId ?? credentialGenerationId,
      ...(located.credentialRef === undefined ? {} : { credentialRef: located.credentialRef })
    })
    if (
      !record ||
      record.publicKey !== located.resolved.publicKey ||
      record.scheme !== located.resolved.scheme ||
      record.attachmentId !== signer.attachmentId ||
      record.origin !== signer.origin
    ) {
      throw new Error('NEAR attached key is missing')
    }
    const readUnlockPassword =
      this.options.readUnlockPassword ?? (() => this.provisioningPassword())
    return Object.freeze({
      password: await readUnlockPassword(),
      authenticatedVault: record.authenticatedVault,
      keyDomainId: record.keyDomainId,
      accountId: record.accountId,
      attachmentId: record.attachmentId
    })
  }

  private provisioningPassword(): Promise<string> {
    const credentials = this.options.credentials
    if (credentials.getProvisioningPassword === undefined) {
      throw new Error('NEAR attached key password is unavailable')
    }
    return credentials.getProvisioningPassword()
  }

  async confirm(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal,
    origin?: string,
    execution?: SigningExecution,
    resume?: LedgerSigningResume<NearSigningPreparePayload>,
    purpose?: LedgerConfidentialSigningPurpose,
    hostTabId?: number,
    hostDocumentId?: string
  ): Promise<SigningResult> {
    if (this.confirming.has(commandId)) {
      const error = new Error('NEAR signing command is already confirming')
      if (hostTabId !== undefined || hostDocumentId !== undefined) {
        await reportLedgerInlineFailure(hostTabId, error, hostDocumentId)
      }
      throw error
    }
    this.confirming.add(commandId)
    let handedOff = false
    try {
      if (
        !this.ledgerPending.has(commandId) &&
        execution?.kind === 'external' &&
        resume &&
        this.options.ledger
      ) {
        const { payload, prepared } = resume
        if (payload.kind === 'pea-near-transaction' || payload.kind === 'pea-near-message') {
          throw new Error('NEAR private execution cannot use a hardware signer')
        }
        const account = await this.options.ledger.resolveAccount(
          keyDomainId,
          payload.chainId,
          payload.accountIndex
        )
        if (!account || account.accountId !== resume.accountId)
          throw new Error('Ledger NEAR recovery account changed')
        const built =
          payload.kind === 'near-transaction'
            ? await buildLedgerNearTransaction(payload, account.publicKey, account.address)
            : await buildLedgerNearMessage(payload, account.publicKey, account.address)
        const digestHex =
          payload.kind === 'near-transaction'
            ? await sha256(new TextEncoder().encode(JSON.stringify(payload.transaction)))
            : await sha256(decodeBase64(built.payloadBase64))
        if (
          prepared.commandId !== commandId ||
          prepared.chainId !== payload.chainId ||
          prepared.execution.kind !== 'external' ||
          prepared.execution.request.encoding !== 'base64' ||
          prepared.execution.request.value !== built.payloadBase64 ||
          execution.request.encoding !== 'base64' ||
          execution.request.value !== built.payloadBase64 ||
          digestHex !== prepared.payloadFingerprint.digestHex ||
          JSON.stringify(built.summary) !== JSON.stringify(prepared.summary) ||
          (this.options.now?.() ?? Date.now()) >= prepared.expiresAt
        ) {
          throw new Error('Ledger NEAR recovery binding is invalid or expired')
        }
        this.ledgerPending.set(commandId, {
          keyDomainId,
          accountIndex: payload.accountIndex,
          account,
          prepared,
          request: {
            kind: payload.kind,
            chainId: payload.chainId as LedgerNearSigningRequest['chainId'],
            path: account.path,
            expectedPublicKey: account.publicKey,
            payloadBase64: built.payloadBase64
          }
        })
      }
      const pending = this.ledgerPending.get(commandId)
      if (pending) {
        this.ledgerPending.delete(commandId)
        if (pending.keyDomainId !== keyDomainId || !this.options.ledger)
          throw new Error('Ledger signing scope changed')
        const validate = async () => {
          if ((this.options.now?.() ?? Date.now()) >= pending.prepared.expiresAt)
            throw new Error('Ledger signing request expired')
          const current =
            (await this.options.ledger?.resolveAccount(
              keyDomainId,
              parseChainId(pending.request.chainId).id,
              pending.accountIndex
            )) ?? null
          if (!sameLedgerAccount(pending.account, current))
            throw new Error('Ledger NEAR account changed')
        }
        await validate()
        const confidentialPurpose = confidentialNearPurpose(purpose)
        handedOff = true
        const response = await this.options.ledger.requestSignature(pending.request, {
          scope: {
            keyDomainId,
            accountId: pending.account.accountId,
            chainId: pending.prepared.chainId
          },
          payloadFingerprint: pending.prepared.payloadFingerprint,
          expiresAt: pending.prepared.expiresAt,
          summary: pending.prepared.summary,
          validate,
          ...(origin === undefined ? {} : { origin }),
          ...(signal === undefined ? {} : { signal }),
          ...(confidentialPurpose !== undefined && pending.request.kind === 'near-nep413-message'
            ? { purpose: confidentialPurpose }
            : {}),
          ...(hostTabId === undefined ? {} : { hostTabId }),
          ...(hostDocumentId === undefined ? {} : { hostDocumentId })
        })
        await validate()
        if (
          response.kind !== pending.request.kind ||
          response.publicKey !== pending.account.publicKey
        ) {
          throw new Error('Ledger NEAR response account does not match')
        }
        const signature = base64ToBytes(response.signatureBase64)
        const digest = new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new Uint8Array(decodeBase64(pending.request.payloadBase64))
          )
        )
        const publicKey = utils.PublicKey.from(pending.account.publicKey).data
        if (
          signature.length !== 64 ||
          !ed25519.verify(signature, digest, publicKey, { zip215: false })
        ) {
          throw new Error('Ledger NEAR response signature is invalid')
        }
        if (pending.request.kind === 'near-nep413-message') {
          return {
            kind: 'signature',
            signature: { encoding: 'base64', value: response.signatureBase64 },
            publicKey: pending.account.publicKey,
            address: pending.account.address
          }
        }
        const signed = await ledgerNearSignedTransaction(
          pending.request.payloadBase64,
          response.signatureBase64
        )
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: signed.signedTransactionBase64 },
          transactionId: signed.transactionHash
        }
      }
      if (execution?.kind === 'external') {
        throw new Error('Ledger NEAR approval session expired; prepare the transfer again')
      }
      const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
      return this.commandClient.execute(
        {
          operation: 'signing.confirm',
          binding,
          payload: { signingCommandId: commandId },
          signal
        },
        parseSignedNearResult
      )
    } catch (error) {
      if ((hostTabId !== undefined || hostDocumentId !== undefined) && !handedOff) {
        await reportLedgerInlineFailure(hostTabId, error, hostDocumentId)
      }
      throw error
    } finally {
      this.confirming.delete(commandId)
    }
  }

  async cancel(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal
  ): Promise<void> {
    if (this.ledgerPending.delete(commandId)) return
    const binding = await this.options.credentials.getCredentialBinding(keyDomainId)
    await this.commandClient.execute(
      {
        operation: 'signing.cancel',
        binding,
        payload: { signingCommandId: commandId },
        signal
      },
      parseCancelledSigning
    )
  }

  destroy(): Promise<void> {
    return this.commandClient.destroy()
  }
}

function confidentialNearPurpose(
  purpose: LedgerConfidentialSigningPurpose | undefined
): LedgerConfidentialSigningPurpose | undefined {
  return purpose === 'confidential-session' || purpose === 'confidential-order-status'
    ? purpose
    : undefined
}

function nearAccessKeyStorageAvailable(): boolean {
  const storage = (globalThis as { chrome?: { storage?: { local?: { get?: unknown } } } }).chrome
    ?.storage?.local
  return typeof storage?.get === 'function'
}

async function locateStoredNearSigner(input: {
  readonly keyDomainId: string
  readonly chainId: string
  readonly accountIndex: number
}): Promise<NearStoredSigner | null> {
  if (!nearAccessKeyStorageAvailable()) return null
  if (input.chainId !== 'near:mainnet' && input.chainId !== 'near:testnet') return null
  const snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
  if (!snapshot) return null
  const accounts = snapshot.accounts.filter(
    account =>
      account.keyDomainId === input.keyDomainId && account.accountIndex === input.accountIndex
  )
  if (accounts.length === 0) return null
  if (accounts.length !== 1) throw new Error('NEAR signing account is ambiguous')
  const account = accounts[0]
  const chainAccounts = snapshot.chainAccounts.filter(
    candidate =>
      candidate.scope.keyDomainId === input.keyDomainId &&
      candidate.scope.accountId === account.id &&
      candidate.scope.chainId === input.chainId
  )
  if (chainAccounts.length === 0) return null
  if (chainAccounts.length !== 1) throw new Error('NEAR signing account is ambiguous')
  const chainAccount = chainAccounts[0]
  if (chainAccount.identity.kind !== 'account-identifier') return null
  const keyDomain = snapshot.keyDomains.find(candidate => candidate.id === input.keyDomainId)
  if (!keyDomain) throw new Error('NEAR signing wallet is missing')
  const source = keyDomain.source
  const wallet = nearTransferSigningWallet({
    walletKind: source.kind,
    nearKeyType: source.kind === 'private-key' ? source.nearKeyType : undefined,
    implicitAddress: readStoredNearImplicitAddress(snapshot.addresses, chainAccount.id)
  })
  try {
    const resolved = await resolveNearSigner(
      keyDomain.id,
      account.id,
      parseNearAccessKeyChainId(input.chainId),
      wallet ?? undefined
    )
    return {
      resolved,
      walletKind: source.kind,
      accountId: account.id,
      credentialRef: keyDomain.credentialRef
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'NEAR wallet key is required') return null
    throw error
  }
}

async function defaultLoadNearAttachedKey(
  input: NearAttachedKeySlotRequest
): Promise<NearAttachedKeySlotRecord | null> {
  if (input.credentialGenerationId === undefined) return null
  return indexedDbNearAttachedKeySlotStore.get(
    nearAttachedKeySlotId({
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      attachmentId: input.attachmentId,
      credentialGenerationId: input.credentialGenerationId
    })
  )
}

function nearPayloadAccountId(
  payload: Extract<NearSigningPreparePayload, { kind: 'near-transaction' | 'near-nep413-message' }>
): string {
  const accountId =
    payload.kind === 'near-transaction' ? payload.transaction.signerId : payload.request.accountId
  if (typeof accountId !== 'string' || accountId.length === 0) {
    throw new Error('NEAR signer account is missing')
  }
  return accountId
}
