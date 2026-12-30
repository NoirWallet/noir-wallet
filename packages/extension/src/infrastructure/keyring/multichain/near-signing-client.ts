import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import type { KeyDomainId } from '@/core/keyring/domain'
import { parseChainId } from '@/core/chains/registry'
import { getNearNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { parseSigningSummary } from '@/core/keyring/domain'
import {
  type KeyringCommandBinding,
  type KeyringCommandPayload,
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningExecution,
  type SigningCommandId,
  type SigningCommandResume,
  type SigningResult
} from '@/core/keyring/ports'
import {
  NEAR_ML_DSA_65_SIGNATURE_BYTES,
  nearTransferSigningWallet,
  nearPublicKeyFromImplicitAccountId,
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
import type { DeviceSigningBinding } from './signing-adapter-common'
import { ed25519 } from '@noble/curves/ed25519'
import * as utils from 'near-api-js/lib/utils/index.js'
import { base64ToBytes } from '@/lib/bytes'
import {
  assembleNearSignedDelegateAction,
  assembleNearSignedTransaction,
  buildNearDelegateActionPayload,
  buildNearMessagePayload,
  buildNearTransactionPayload
} from './near-signing-payload'
import { sha256, decodeBase64, type SigningInteraction } from './signing-adapter-common'
import { NativeSigningCommands, type NativeDevice } from './native-signing-commands'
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

export type NearDelegateActionSigningPreparePayload = Extract<
  NearSigningPreparePayload,
  { readonly kind: 'near-delegate-action' }
>

function signingMode(payload: NearSigningPreparePayload) {
  return payload.kind === 'pea-near-transaction' || payload.kind === 'pea-near-message'
    ? ('private' as const)
    : ('main' as const)
}

export interface NearPeaAccount {
  readonly address: string
  readonly publicKey: string
  readonly curve: 'ed25519'
  readonly derivationScheme: 'pea_v2' | 'device'
  readonly parent: Readonly<{ readonly accountIndex: number }>
}

function nearSigningOperation(kind: NearSigningPreparePayload['kind']): 'transaction' | 'message' {
  return kind === 'near-transaction' ||
    kind === 'pea-near-transaction' ||
    kind === 'near-delegate-action'
    ? 'transaction'
    : 'message'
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

export type NearDevice = NativeDevice<
  Readonly<{
    kind: 'near-transaction' | 'near-nep413-message' | 'near-delegate-action'
    payloadBase64: string
  }>,
  Readonly<{
    kind: 'near-transaction' | 'near-nep413-message' | 'near-delegate-action'
    publicKey: string
    signatureBase64: string
  }>
>

export interface NearMultichainSigningClientOptions {
  readonly credentials: NearSigningCredentialBindingProvider
  readonly device?: NearDevice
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
    readonly accountId?: string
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

function parseSignedNearDelegateAction(value: unknown): SigningResult {
  const record = readRecord(value, 'Signed NEAR delegate action')
  assertExactKeys(record, ['kind', 'payload'], [], 'Signed NEAR delegate action')
  readLiteral(record.kind, ['signed-payload'], 'signed NEAR result kind')
  const payload = readRecord(record.payload, 'Signed NEAR delegate action payload')
  assertExactKeys(payload, ['encoding', 'value'], [], 'Signed NEAR delegate action payload')
  readLiteral(payload.encoding, ['base64'], 'signed NEAR payload encoding')
  return Object.freeze({
    kind: 'signed-payload' as const,
    payload: Object.freeze({
      encoding: 'base64' as const,
      value: parseCanonicalBase64(payload.value, 'signed NEAR delegate action')
    })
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
  if (record.kind === 'signature') return parseSignedNearMessage(value)
  if (record.kind === 'signed-payload' && record.transactionId === undefined) {
    return parseSignedNearDelegateAction(value)
  }
  return parseSignedNearTransaction(value)
}

function parseCancelledSigning(value: unknown): boolean {
  const record = readRecord(value, 'Cancelled NEAR signing command')
  assertExactKeys(record, ['cancelled'], [], 'Cancelled NEAR signing command')
  return readBoolean(record.cancelled, 'cancelled NEAR signing state')
}

export class NearMultichainSigningClient {
  private readonly commandClient: MultichainCommandClient
  private readonly commands: NativeSigningCommands<
    NearSigningPreparePayload,
    Parameters<NearDevice['requestSignature']>[0],
    Awaited<ReturnType<NearDevice['requestSignature']>>
  >
  constructor(private readonly options: NearMultichainSigningClientOptions) {
    this.commands = new NativeSigningCommands(
      options,
      async (payload, account) => {
        if ((account.mode ?? 'main') !== signingMode(payload))
          throw new Error('NEAR execution identity changed')
        if (payload.kind === 'near-delegate-action') {
          const built = await buildNearDelegateActionPayload(
            payload,
            account.publicKey,
            account.address
          )
          return {
            request: Object.freeze({
              kind: 'near-delegate-action' as const,
              payloadBase64: built.payloadBase64
            }),
            bytes: built.payloadBase64,
            summary: built.summary,
            digestHex: await sha256(
              new TextEncoder().encode(JSON.stringify(payload.delegateAction))
            )
          }
        }
        const transaction =
          payload.kind === 'near-transaction' || payload.kind === 'pea-near-transaction'
        const built = transaction
          ? await buildNearTransactionPayload(
              { ...payload, kind: 'near-transaction' },
              account.publicKey,
              account.address
            )
          : await buildNearMessagePayload(
              { ...payload, kind: 'near-nep413-message' },
              account.publicKey,
              account.address
            )
        const digestHex = transaction
          ? await sha256(new TextEncoder().encode(JSON.stringify(payload.transaction)))
          : await sha256(decodeBase64(built.payloadBase64))

        return {
          request: Object.freeze({
            kind: transaction ? ('near-transaction' as const) : ('near-nep413-message' as const),
            payloadBase64: built.payloadBase64
          }),
          bytes: built.payloadBase64,
          summary: built.summary,
          digestHex
        }
      },
      async (pending, response) => {
        if (
          response.kind !== pending.request.kind ||
          response.publicKey !== pending.account.publicKey
        ) {
          throw new Error('NEAR response account does not match')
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
          throw new Error('NEAR response signature is invalid')
        }
        if (pending.request.kind === 'near-nep413-message') {
          return {
            kind: 'signature',
            signature: { encoding: 'base64', value: response.signatureBase64 },
            publicKey: pending.account.publicKey,
            address: pending.account.address
          }
        }
        if (pending.request.kind === 'near-delegate-action') {
          return {
            kind: 'signed-payload',
            payload: {
              encoding: 'base64',
              value: await assembleNearSignedDelegateAction(
                pending.request.payloadBase64,
                response.signatureBase64
              )
            }
          }
        }
        const signed = await assembleNearSignedTransaction(
          pending.request.payloadBase64,
          response.signatureBase64
        )
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: signed.signedTransactionBase64 },
          transactionId: signed.transactionHash
        }
      },
      signingMode
    )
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
    if (this.options.device) {
      const account = await this.options.device.resolveAccount(
        keyDomainId,
        parseChainId(getNearNetworkConfig(DEFAULT_NETWORK).chainId).id,
        accountIndex,
        'private'
      )
      signal?.throwIfAborted()
      if (account) {
        if (
          account.mode !== 'private' ||
          nearPublicKeyFromImplicitAccountId(account.address) !== account.publicKey
        )
          throw new Error('Invalid NEAR Incognito binding')
        return {
          address: account.address,
          publicKey: account.publicKey,
          curve: 'ed25519',
          derivationScheme: 'device',
          parent: { accountIndex }
        }
      }
    }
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
    const selected = located?.resolved.signer
    if (selected?.kind !== 'attached-key') {
      const account = await this.options.device?.resolveAccount(
        keyDomainId,
        payload.chainId,
        payload.accountIndex,
        signingMode(payload)
      )
      if (
        selected?.kind === 'hardware' &&
        (!account ||
          located?.resolved.scheme !== 'ed25519' ||
          account.bindingId !== selected.vendor ||
          account.path !== selected.derivationPath ||
          account.publicKey !== located.resolved.publicKey)
      )
        throw new Error('NEAR signing account changed')
      if (account) {
        return this.commands.prepare(keyDomainId, payload, account)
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
    if (
      payload.kind !== 'near-transaction' &&
      payload.kind !== 'near-nep413-message' &&
      payload.kind !== 'near-delegate-action'
    ) {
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
      accountIndex: payload.accountIndex,
      accountId: nearPayloadAccountId(payload)
    })
  }

  private async dispatchNearSigner(
    keyDomainId: KeyDomainId,
    payload: NearSigningPreparePayload,
    located: NearStoredSigner | null,
    credentialGenerationId: string,
    signal?: AbortSignal
  ): Promise<NearSigningPreparePayload> {
    if (
      payload.kind !== 'near-transaction' &&
      payload.kind !== 'near-nep413-message' &&
      payload.kind !== 'near-delegate-action'
    ) {
      return payload
    }
    const attached = located?.resolved.signer.kind === 'attached-key'
    if (!located) return payload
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
    if (payload.kind === 'near-delegate-action') {
      const delegateAction =
        payload.delegateAction.accountIndex === accountIndex
          ? payload.delegateAction
          : { ...payload.delegateAction, accountIndex }
      return {
        kind: payload.kind,
        chainId: payload.chainId,
        accountIndex,
        delegateAction,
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
    interaction?: string | SigningInteraction,
    execution?: SigningExecution,
    resume?: SigningCommandResume<NearSigningPreparePayload>,
    purpose?: DeviceSigningBinding['purpose'],
    clusterTransfer?: DeviceSigningBinding['clusterTransfer']
  ): Promise<SigningResult> {
    return this.commands.confirm(
      keyDomainId,
      commandId,
      signal,
      interaction,
      execution,
      resume,
      async () => {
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
      },
      confidentialNearPurpose(purpose),
      clusterTransfer
    )
  }

  refreshExpiry(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    deadlineAt?: number
  ): number | null {
    return this.commands.refreshExpiry(keyDomainId, commandId, deadlineAt)
  }

  async cancel(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal
  ): Promise<void> {
    if (this.commands.cancel(keyDomainId, commandId)) return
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
    this.commands.destroy()
    return this.commandClient.destroy()
  }
}

function confidentialNearPurpose(
  purpose: DeviceSigningBinding['purpose'] | undefined
): DeviceSigningBinding['purpose'] | undefined {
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
    implicitAddress: readStoredNearImplicitAddress(
      snapshot.addresses,
      chainAccount.id,
      chainAccount.identity.value
    )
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
  payload: Extract<
    NearSigningPreparePayload,
    { kind: 'near-transaction' | 'near-nep413-message' | 'near-delegate-action' }
  >
): string {
  const accountId =
    payload.kind === 'near-transaction'
      ? payload.transaction.signerId
      : payload.kind === 'near-delegate-action'
        ? payload.delegateAction.signerId
        : payload.request.accountId
  if (typeof accountId !== 'string' || accountId.length === 0) {
    throw new Error('NEAR signer account is missing')
  }
  return accountId
}
