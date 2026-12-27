import type { ChainId } from '@/core/chains/domain'
import { parseNearAnyPublicKey } from '@/core/chains/near'
import { parseSigningSummary } from '@/core/keyring/domain/signing-summary-validation'
import { assertNearMlDsaSummaryBinding } from '@/core/keyring/domain/signing-summary-validation-near'
import type {
  NearAccessKeyPermissionSummary,
  NearActionSummary
} from '@/core/keyring/domain/signing-summary'
import type {
  PreparedSigningCommand,
  SigningCommandId,
  SigningResult
} from '@/core/keyring/ports/signing'
import {
  assertExactKeys,
  assertRawEd25519AccountMatches,
  parseRawEd25519Account,
  parseRawNearMlDsaAccessKey,
  parseRawPreparedValue,
  parseRawSignedNearDelegateAction,
  parseRawSignedNearMessage,
  parseRawSignedNearTransaction,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal,
  type RawDerivedEd25519Account,
  type RawNearMlDsaAccessKey,
  type UnknownRecord
} from '@/core/keyring/protocol/raw-wallet-engine'
import {
  canonicalContent,
  decodeBase64,
  MAX_SIGNING_ACCOUNT_INDEX,
  preparedCommand,
  sha256,
  utf8Bytes
} from './signing-adapter-common'

export interface NearPeaSigningBinding {
  readonly expectedAddress: string
  readonly expectedPublicKey: string
  readonly mainAddress: string
}

export interface NearAttachedKeySigningMaterial {
  readonly password: string
  readonly authenticatedVault: Uint8Array
  readonly keyDomainId: string
  readonly accountId: string
  readonly attachmentId: string
}

export type NearSigningPreparePayload =
  | Readonly<{
      kind: 'near-transaction'
      chainId: ChainId
      accountIndex: number
      transaction: UnknownRecord
      scheme?: 'ml-dsa-65'
      signingPublicKey?: string
      attachedKey?: NearAttachedKeySigningMaterial
    }>
  | Readonly<{
      kind: 'pea-near-transaction'
      chainId: ChainId
      accountIndex: number
      transaction: UnknownRecord
    }>
  | Readonly<{
      kind: 'near-nep413-message'
      chainId: ChainId
      accountIndex: number
      request: UnknownRecord
      scheme?: 'ml-dsa-65'
      signingPublicKey?: string
      attachedKey?: NearAttachedKeySigningMaterial
    }>
  | Readonly<{
      kind: 'pea-near-message'
      chainId: ChainId
      accountIndex: number
      request: UnknownRecord
    }>
  | Readonly<{
      kind: 'near-delegate-action'
      chainId: ChainId
      accountIndex: number
      delegateAction: UnknownRecord
      scheme?: 'ml-dsa-65'
      signingPublicKey?: string
      attachedKey?: NearAttachedKeySigningMaterial
    }>

export type NearPendingSigningKind = NearSigningPreparePayload['kind']

export interface AdaptedNearPreparedSigning {
  readonly rawRequestId: number
  readonly kind: NearPendingSigningKind
  readonly account: RawDerivedEd25519Account | RawNearMlDsaAccessKey
  readonly prepared: PreparedSigningCommand
}

function readChainId(value: unknown): ChainId {
  const chainId = readString(value, 'chainId', 64)
  if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') {
    throw new Error('Unsupported near chain ID')
  }
  return chainId as ChainId
}

function readCanonicalBase64(value: unknown, label: string, maximum: number): string {
  const parsed = readString(value, label, maximum)
  if (
    parsed.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed)
  ) {
    throw new Error(`${label} must be canonical base64`)
  }
  return parsed
}

export function parseNearSigningPreparePayload(value: unknown): NearSigningPreparePayload {
  const record = readRecord(value, 'signing.prepare payload')
  const kind = readLiteral(
    record.kind,
    [
      'near-transaction',
      'pea-near-transaction',
      'near-nep413-message',
      'pea-near-message',
      'near-delegate-action'
    ],
    'signing.prepare kind'
  )
  if (kind === 'near-delegate-action') {
    const mlDsa = readMlDsaSigningFields(record)
    assertExactKeys(
      record,
      mlDsa
        ? ['kind', 'chainId', 'accountIndex', 'delegateAction', 'scheme', 'signingPublicKey']
        : ['kind', 'chainId', 'accountIndex', 'delegateAction'],
      ['attachedKey'],
      'payload'
    )
    const chainId = readChainId(record.chainId)
    const delegateAction = readRecord(record.delegateAction, 'delegateAction')
    assertExactKeys(
      delegateAction,
      ['chainId', 'accountIndex', 'signerId', 'receiverId', 'actions', 'nonce', 'maxBlockHeight'],
      [],
      'delegateAction'
    )
    if (Object.prototype.hasOwnProperty.call(delegateAction, 'blockHash')) {
      throw new Error('NEAR delegate actions cannot include blockHash')
    }
    const accountIndex = readSafeInteger(
      record.accountIndex,
      'accountIndex',
      MAX_SIGNING_ACCOUNT_INDEX
    )
    if (delegateAction.chainId !== chainId || delegateAction.accountIndex !== accountIndex) {
      throw new Error('NEAR delegate action account binding does not match the command')
    }
    readArray(
      delegateAction.actions,
      'delegateAction.actions',
      item => readRecord(item, 'NEAR action'),
      100
    )
    const parsedDelegateAction = Object.freeze(delegateAction)
    const attachedKey = readAttachedKeySigningMaterial(record)
    if (mlDsa) {
      return Object.freeze({
        kind: 'near-delegate-action' as const,
        chainId,
        accountIndex,
        delegateAction: parsedDelegateAction,
        scheme: 'ml-dsa-65' as const,
        signingPublicKey: mlDsa,
        ...(attachedKey === undefined ? {} : { attachedKey })
      })
    }
    return Object.freeze({
      kind: 'near-delegate-action' as const,
      chainId,
      accountIndex,
      delegateAction: parsedDelegateAction,
      ...(attachedKey === undefined ? {} : { attachedKey })
    })
  }
  if (kind === 'near-transaction' || kind === 'pea-near-transaction') {
    const mlDsa = kind === 'near-transaction' && readMlDsaSigningFields(record)
    assertExactKeys(
      record,
      mlDsa
        ? ['kind', 'chainId', 'accountIndex', 'transaction', 'scheme', 'signingPublicKey']
        : ['kind', 'chainId', 'accountIndex', 'transaction'],
      kind === 'near-transaction' ? ['attachedKey'] : [],
      'payload'
    )
    const chainId = readChainId(record.chainId)
    const transaction = readRecord(record.transaction, 'transaction')
    assertExactKeys(
      transaction,
      ['chainId', 'accountIndex', 'signerId', 'receiverId', 'nonce', 'blockHash', 'actions'],
      [],
      'transaction'
    )
    const accountIndex = readSafeInteger(
      record.accountIndex,
      'accountIndex',
      MAX_SIGNING_ACCOUNT_INDEX
    )
    if (transaction.chainId !== chainId || transaction.accountIndex !== accountIndex) {
      throw new Error('NEAR transaction account binding does not match the command')
    }
    readArray(
      transaction.actions,
      'transaction.actions',
      item => readRecord(item, 'NEAR action'),
      100
    )
    const parsedTransaction = Object.freeze(transaction)
    const attachedKey =
      kind === 'near-transaction' ? readAttachedKeySigningMaterial(record) : undefined
    if (mlDsa) {
      return Object.freeze({
        kind: 'near-transaction' as const,
        chainId,
        accountIndex,
        transaction: parsedTransaction,
        scheme: 'ml-dsa-65' as const,
        signingPublicKey: mlDsa,
        ...(attachedKey === undefined ? {} : { attachedKey })
      })
    }
    return Object.freeze({
      kind,
      chainId,
      accountIndex,
      transaction: parsedTransaction,
      ...(attachedKey === undefined ? {} : { attachedKey })
    })
  }
  const mlDsa = kind === 'near-nep413-message' && readMlDsaSigningFields(record)
  assertExactKeys(
    record,
    mlDsa
      ? ['kind', 'chainId', 'accountIndex', 'request', 'scheme', 'signingPublicKey']
      : ['kind', 'chainId', 'accountIndex', 'request'],
    kind === 'near-nep413-message' ? ['attachedKey'] : [],
    'payload'
  )
  const chainId = readChainId(record.chainId)
  const request = readRecord(record.request, 'request')
  assertExactKeys(
    request,
    [
      'chainId',
      'accountIndex',
      'accountId',
      'message',
      'recipient',
      'nonce',
      'callbackUrl',
      'state'
    ],
    [],
    'request'
  )
  const accountIndex = readSafeInteger(
    record.accountIndex,
    'accountIndex',
    MAX_SIGNING_ACCOUNT_INDEX
  )
  if (request.chainId !== chainId || request.accountIndex !== accountIndex) {
    throw new Error('NEAR message account binding does not match the command')
  }
  const parsedRequest = Object.freeze(request)
  const attachedKey =
    kind === 'near-nep413-message' ? readAttachedKeySigningMaterial(record) : undefined
  if (mlDsa) {
    return Object.freeze({
      kind: 'near-nep413-message' as const,
      chainId,
      accountIndex,
      request: parsedRequest,
      scheme: 'ml-dsa-65' as const,
      signingPublicKey: mlDsa,
      ...(attachedKey === undefined ? {} : { attachedKey })
    })
  }
  return Object.freeze({
    kind,
    chainId,
    accountIndex,
    request: parsedRequest,
    ...(attachedKey === undefined ? {} : { attachedKey })
  })
}

function readAttachedKeySigningMaterial(
  record: UnknownRecord
): NearAttachedKeySigningMaterial | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, 'attachedKey')) return undefined
  const value = readRecord(record.attachedKey, 'attachedKey')
  assertExactKeys(
    value,
    ['password', 'authenticatedVault', 'keyDomainId', 'accountId', 'attachmentId'],
    [],
    'attachedKey'
  )
  const authenticatedVault = value.authenticatedVault
  if (
    !(authenticatedVault instanceof Uint8Array) ||
    authenticatedVault.byteLength === 0 ||
    authenticatedVault.byteLength > 256 * 1024
  ) {
    throw new Error('attachedKey authenticatedVault is invalid')
  }
  return Object.freeze({
    password: readString(value.password, 'attachedKey.password', 1024 * 1024),
    authenticatedVault: new Uint8Array(authenticatedVault),
    keyDomainId: readString(value.keyDomainId, 'attachedKey.keyDomainId', 512),
    accountId: readString(value.accountId, 'attachedKey.accountId', 512),
    attachmentId: readString(value.attachmentId, 'attachedKey.attachmentId', 512)
  })
}

function readMlDsaSigningFields(record: UnknownRecord): string | false {
  const hasScheme = Object.prototype.hasOwnProperty.call(record, 'scheme')
  const hasKey = Object.prototype.hasOwnProperty.call(record, 'signingPublicKey')
  if (!hasScheme && !hasKey) return false
  if (record.scheme !== 'ml-dsa-65' || typeof record.signingPublicKey !== 'string') {
    throw new Error('NEAR ML-DSA signing payload is invalid')
  }
  const key = parseNearAnyPublicKey(record.signingPublicKey)
  if (key.scheme !== 'ml-dsa-65') throw new Error('NEAR ML-DSA signing payload is invalid')
  return key.publicKey
}

function nearPermission(value: unknown): NearAccessKeyPermissionSummary {
  const record = readRecord(value, 'NEAR permission')
  const type = readLiteral(record.type, ['fullAccess', 'functionCall'], 'permission.type')
  if (type === 'fullAccess') {
    assertExactKeys(record, ['type'], [], 'permission')
    return Object.freeze({ kind: 'full-access' })
  }
  assertExactKeys(record, ['type', 'allowanceYocto', 'receiverId', 'methodNames'], [], 'permission')
  return Object.freeze({
    kind: 'function-call',
    allowanceYocto:
      record.allowanceYocto === null
        ? null
        : readUnsignedDecimal(record.allowanceYocto, 'allowanceYocto'),
    receiverId: readString(record.receiverId, 'receiverId', 128),
    methodNames: readArray(
      record.methodNames,
      'methodNames',
      item => readString(item, 'methodName', 256),
      100
    )
  })
}

async function nearAction(value: unknown): Promise<NearActionSummary> {
  const record = readRecord(value, 'NEAR action')
  const type = readLiteral(
    record.type,
    [
      'createAccount',
      'deployContract',
      'functionCall',
      'transfer',
      'stake',
      'addKey',
      'deleteKey',
      'deleteAccount'
    ],
    'action.type'
  )
  switch (type) {
    case 'createAccount':
      assertExactKeys(record, ['type'], [], 'action')
      return Object.freeze({ kind: 'create-account' })
    case 'deployContract':
      assertExactKeys(record, ['type', 'codeSha256', 'codeByteLength'], [], 'action')
      return Object.freeze({
        kind: 'deploy-contract',
        code: {
          sha256: readString(record.codeSha256, 'codeSha256', 66).replace(/^0x/, ''),
          byteLength: readSafeInteger(record.codeByteLength, 'codeByteLength', 4 * 1024 * 1024)
        }
      })
    case 'functionCall': {
      assertExactKeys(
        record,
        [
          'type',
          'methodName',
          'args',
          'argsSha256',
          'argsByteLength',
          'argsUtf8Preview',
          'argsPreviewTruncated',
          'gas',
          'depositYocto'
        ],
        [],
        'action'
      )
      const args = readCanonicalBase64(record.args, 'args', 2 * 1024 * 1024)
      return Object.freeze({
        kind: 'function-call',
        methodName: readString(record.methodName, 'methodName', 256),
        args: await canonicalContent(decodeBase64(args), 'base64'),
        gas: readUnsignedDecimal(record.gas, 'gas'),
        depositYocto: readUnsignedDecimal(record.depositYocto, 'depositYocto')
      })
    }
    case 'transfer':
      assertExactKeys(record, ['type', 'depositYocto'], [], 'action')
      return Object.freeze({
        kind: 'transfer',
        depositYocto: readUnsignedDecimal(record.depositYocto, 'depositYocto')
      })
    case 'stake':
      assertExactKeys(record, ['type', 'stakeYocto', 'publicKey'], [], 'action')
      return Object.freeze({
        kind: 'stake',
        stakeYocto: readUnsignedDecimal(record.stakeYocto, 'stakeYocto'),
        publicKey: readString(record.publicKey, 'publicKey', 128)
      })
    case 'addKey':
      assertExactKeys(record, ['type', 'publicKey', 'nonce', 'permission'], [], 'action')
      return Object.freeze({
        kind: 'add-key',
        publicKey: parseNearAnyPublicKey(readString(record.publicKey, 'publicKey', 4096)).publicKey,
        nonce: readUnsignedDecimal(record.nonce, 'nonce'),
        permission: nearPermission(record.permission)
      })
    case 'deleteKey':
      assertExactKeys(record, ['type', 'publicKey'], [], 'action')
      return Object.freeze({
        kind: 'delete-key',
        publicKey: parseNearAnyPublicKey(readString(record.publicKey, 'publicKey', 4096)).publicKey
      })
    case 'deleteAccount':
      assertExactKeys(record, ['type', 'beneficiaryId'], [], 'action')
      return Object.freeze({
        kind: 'delete-account',
        beneficiaryId: readString(record.beneficiaryId, 'beneficiaryId', 128)
      })
  }
}

function assertPreparedNearAccount(
  account: RawDerivedEd25519Account,
  chainId: string,
  accountIndex: number,
  imported: boolean,
  pea: NearPeaSigningBinding | undefined
): void {
  if (!pea) {
    assertRawEd25519AccountMatches(account, 'near', chainId, accountIndex, imported)
    return
  }
  // The prepared PEA account is an imported ed25519 key. The parent index is bound by
  // the derived implicit account, which must stay distinct from the main NEAR account.
  if (
    account.accountId !== `${chainId}:${account.address}` ||
    account.addressScheme !== 'near' ||
    account.derivationScheme !== 'imported' ||
    account.derivationPath !== 'm' ||
    account.address !== pea.expectedAddress ||
    account.publicKey !== pea.expectedPublicKey ||
    account.address === pea.mainAddress
  ) {
    throw new Error('Prepared NEAR PEA signer does not match its parent account')
  }
}

function transactionChangesNearKey(transaction: UnknownRecord): boolean {
  if (!Array.isArray(transaction.actions)) return false
  return transaction.actions.some(action => {
    if (typeof action !== 'object' || action === null) return false
    const type = Reflect.get(action, 'type')
    return type === 'addKey' || type === 'deleteKey'
  })
}

function assertPreparedNearKeyChange(
  transaction: UnknownRecord,
  summary: UnknownRecord,
  actions: readonly NearActionSummary[]
): void {
  const changesKey =
    actions.some(action => action.kind === 'add-key' || action.kind === 'delete-key') ||
    transactionChangesNearKey(transaction)
  if (!changesKey) return
  if (!sameAccount(summary.signerId, summary.receiverId)) {
    throw new Error('NEAR key change requires the receiver account to equal the signer')
  }
  if (!sameAccount(transaction.signerId, transaction.receiverId)) {
    throw new Error('NEAR key change requires the receiver account to equal the signer')
  }
}

function sameAccount(signerId: unknown, receiverId: unknown): boolean {
  return typeof signerId === 'string' && signerId.length > 0 && signerId === receiverId
}

async function adaptNearTransaction(
  raw: unknown,
  payload: Extract<
    NearSigningPreparePayload,
    { kind: 'near-transaction' | 'pea-near-transaction' }
  >,
  commandId: SigningCommandId,
  expiresAt: number,
  imported: boolean,
  pea: NearPeaSigningBinding | undefined
): Promise<AdaptedNearPreparedSigning> {
  if (payload.kind === 'near-transaction' && payload.scheme === 'ml-dsa-65') {
    return adaptMlDsaTransaction(raw, payload, commandId, expiresAt)
  }
  const prepared = parseRawPreparedValue(raw, 'PreparedNearTransaction')
  assertExactKeys(
    prepared.value,
    ['requestId', 'account', 'transactionHash', 'summary'],
    [],
    'prepared'
  )
  const account = parseRawEd25519Account(prepared.value.account, 'near')
  assertPreparedNearAccount(
    account,
    payload.chainId,
    payload.accountIndex,
    imported,
    payload.kind === 'pea-near-transaction' ? pea : undefined
  )
  const rawSummary = readRecord(prepared.value.summary, 'PreparedNearTransaction.summary')
  assertExactKeys(
    rawSummary,
    [
      'chainId',
      'signerId',
      'receiverId',
      'signingPublicKey',
      'signingImplicitAccountId',
      'accountKeyBinding',
      'nonce',
      'blockHash',
      'transactionHash',
      'totalDepositYocto',
      'actions'
    ],
    [],
    'NEAR summary'
  )
  if (
    rawSummary.chainId !== payload.chainId ||
    rawSummary.signingPublicKey !== account.publicKey ||
    rawSummary.signingImplicitAccountId !== account.address
  ) {
    throw new Error('Prepared NEAR transaction signer does not match')
  }
  const actions = await Promise.all(
    readArray(rawSummary.actions, 'actions', item => item, 100).map(nearAction)
  )
  assertPreparedNearKeyChange(payload.transaction, rawSummary, actions)
  const summary = parseSigningSummary(
    {
      schema: 'near.transaction.v1',
      chainId: payload.chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: rawSummary.signerId,
        publicKey: account.publicKey,
        nonce: rawSummary.nonce,
        receiverId: rawSummary.receiverId,
        blockHash: rawSummary.blockHash,
        actions
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'transaction' }
  )
  return Object.freeze({
    rawRequestId: prepared.requestId,
    kind: payload.kind,
    account,
    prepared: preparedCommand(
      commandId,
      payload.chainId,
      'transaction',
      summary,
      await sha256(utf8Bytes(JSON.stringify(payload.transaction))),
      expiresAt
    )
  })
}

async function adaptNearMessage(
  raw: unknown,
  payload: Extract<NearSigningPreparePayload, { kind: 'near-nep413-message' | 'pea-near-message' }>,
  commandId: SigningCommandId,
  expiresAt: number,
  imported: boolean,
  pea: NearPeaSigningBinding | undefined
): Promise<AdaptedNearPreparedSigning> {
  if (payload.kind === 'near-nep413-message' && payload.scheme === 'ml-dsa-65') {
    return adaptMlDsaMessage(raw, payload, commandId, expiresAt)
  }
  const prepared = parseRawPreparedValue(raw, 'PreparedNearMessage')
  assertExactKeys(prepared.value, ['requestId', 'account', 'summary'], [], 'prepared')
  const account = parseRawEd25519Account(prepared.value.account, 'near')
  assertPreparedNearAccount(
    account,
    payload.chainId,
    payload.accountIndex,
    imported,
    payload.kind === 'pea-near-message' ? pea : undefined
  )
  const rawSummary = readRecord(prepared.value.summary, 'PreparedNearMessage.summary')
  assertExactKeys(
    rawSummary,
    [
      'chainId',
      'accountId',
      'publicKey',
      'signingImplicitAccountId',
      'accountKeyBinding',
      'message',
      'recipient',
      'nonce',
      'callbackUrl',
      'state',
      'signingHash',
      'requiresFullAccessKey'
    ],
    [],
    'NEAR message summary'
  )
  if (
    rawSummary.chainId !== payload.chainId ||
    rawSummary.publicKey !== account.publicKey ||
    rawSummary.signingImplicitAccountId !== account.address
  )
    throw new Error('Prepared NEAR message signer does not match')
  const messageBytes = utf8Bytes(readString(rawSummary.message, 'message', 256 * 1024))
  const message = await canonicalContent(messageBytes, 'utf8')
  const summary = parseSigningSummary(
    {
      schema: 'near.nep413-message.v1',
      chainId: payload.chainId,
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: rawSummary.accountId,
        publicKey: account.publicKey,
        message,
        nonceBase64: rawSummary.nonce,
        recipient: rawSummary.recipient,
        callbackUrl: rawSummary.callbackUrl
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'message' }
  )
  return Object.freeze({
    rawRequestId: prepared.requestId,
    kind: payload.kind,
    account,
    prepared: preparedCommand(
      commandId,
      payload.chainId,
      'message',
      summary,
      await sha256(utf8Bytes(JSON.stringify(payload.request))),
      expiresAt
    )
  })
}

async function adaptMlDsaTransaction(
  raw: unknown,
  payload: Extract<NearSigningPreparePayload, { kind: 'near-transaction' }>,
  commandId: SigningCommandId,
  expiresAt: number
): Promise<AdaptedNearPreparedSigning> {
  if (payload.scheme !== 'ml-dsa-65' || payload.signingPublicKey === undefined) {
    throw new Error('Invalid NEAR signing payload')
  }
  const prepared = parseRawPreparedValue(raw, 'PreparedNearTransaction')
  assertExactKeys(
    prepared.value,
    ['requestId', 'account', 'transactionHash', 'summary'],
    [],
    'prepared'
  )
  const account = parseRawNearMlDsaAccessKey(prepared.value.account)
  if (account.chainId !== payload.chainId) {
    throw new Error('Prepared NEAR transaction signer does not match')
  }
  const rawSummary = readRecord(prepared.value.summary, 'PreparedNearTransaction.summary')
  assertNearMlDsaSummaryBinding({
    accountKeyBinding: rawSummary.accountKeyBinding,
    signingImplicitAccountIdPresent: Object.prototype.hasOwnProperty.call(
      rawSummary,
      'signingImplicitAccountId'
    ),
    summaryPublicKey: rawSummary.signingPublicKey,
    primaryPublicKey: payload.signingPublicKey
  })
  if (rawSummary.signingPublicKey !== account.publicKey || rawSummary.chainId !== payload.chainId) {
    throw new Error('Prepared NEAR transaction signer does not match')
  }
  assertExactKeys(
    rawSummary,
    [
      'chainId',
      'signerId',
      'receiverId',
      'signingPublicKey',
      'accountKeyBinding',
      'nonce',
      'blockHash',
      'transactionHash',
      'totalDepositYocto',
      'actions'
    ],
    [],
    'NEAR summary'
  )
  const actions = await Promise.all(
    readArray(rawSummary.actions, 'actions', item => item, 100).map(nearAction)
  )
  assertPreparedNearKeyChange(payload.transaction, rawSummary, actions)
  const summary = parseSigningSummary(
    {
      schema: 'near.transaction.v1',
      chainId: payload.chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: rawSummary.signerId,
        publicKey: account.publicKey,
        nonce: rawSummary.nonce,
        receiverId: rawSummary.receiverId,
        blockHash: rawSummary.blockHash,
        actions
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'transaction' }
  )
  return Object.freeze({
    rawRequestId: prepared.requestId,
    kind: payload.kind,
    account,
    prepared: preparedCommand(
      commandId,
      payload.chainId,
      'transaction',
      summary,
      await sha256(utf8Bytes(JSON.stringify(payload.transaction))),
      expiresAt
    )
  })
}

async function adaptMlDsaMessage(
  raw: unknown,
  payload: Extract<NearSigningPreparePayload, { kind: 'near-nep413-message' }>,
  commandId: SigningCommandId,
  expiresAt: number
): Promise<AdaptedNearPreparedSigning> {
  if (payload.scheme !== 'ml-dsa-65' || payload.signingPublicKey === undefined) {
    throw new Error('Invalid NEAR signing payload')
  }
  const prepared = parseRawPreparedValue(raw, 'PreparedNearMessage')
  assertExactKeys(prepared.value, ['requestId', 'account', 'summary'], [], 'prepared')
  const account = parseRawNearMlDsaAccessKey(prepared.value.account)
  if (account.chainId !== payload.chainId) {
    throw new Error('Prepared NEAR message signer does not match')
  }
  const rawSummary = readRecord(prepared.value.summary, 'PreparedNearMessage.summary')
  if (rawSummary.requiresFullAccessKey !== true) {
    throw new Error('Prepared NEAR ML-DSA message requires a FullAccess key')
  }
  assertNearMlDsaSummaryBinding({
    accountKeyBinding: rawSummary.accountKeyBinding,
    signingImplicitAccountIdPresent: Object.prototype.hasOwnProperty.call(
      rawSummary,
      'signingImplicitAccountId'
    ),
    summaryPublicKey: rawSummary.publicKey,
    primaryPublicKey: payload.signingPublicKey
  })
  if (rawSummary.publicKey !== account.publicKey || rawSummary.chainId !== payload.chainId) {
    throw new Error('Prepared NEAR message signer does not match')
  }
  assertExactKeys(
    rawSummary,
    [
      'chainId',
      'accountId',
      'publicKey',
      'accountKeyBinding',
      'message',
      'recipient',
      'nonce',
      'callbackUrl',
      'state',
      'signingHash',
      'requiresFullAccessKey'
    ],
    [],
    'NEAR message summary'
  )
  const messageBytes = utf8Bytes(readString(rawSummary.message, 'message', 256 * 1024))
  const message = await canonicalContent(messageBytes, 'utf8')
  const summary = parseSigningSummary(
    {
      schema: 'near.nep413-message.v1',
      chainId: payload.chainId,
      operation: 'message',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: rawSummary.accountId,
        publicKey: account.publicKey,
        message,
        nonceBase64: rawSummary.nonce,
        recipient: rawSummary.recipient,
        callbackUrl: rawSummary.callbackUrl
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'message' }
  )
  return Object.freeze({
    rawRequestId: prepared.requestId,
    kind: payload.kind,
    account,
    prepared: preparedCommand(
      commandId,
      payload.chainId,
      'message',
      summary,
      await sha256(utf8Bytes(JSON.stringify(payload.request))),
      expiresAt
    )
  })
}

async function adaptNearDelegateAction(
  raw: unknown,
  payload: Extract<NearSigningPreparePayload, { kind: 'near-delegate-action' }>,
  commandId: SigningCommandId,
  expiresAt: number,
  imported: boolean
): Promise<AdaptedNearPreparedSigning> {
  const prepared = parseRawPreparedValue(raw, 'PreparedNearDelegateAction')
  assertExactKeys(prepared.value, ['requestId', 'account', 'summary'], [], 'prepared')
  const mlDsa = payload.scheme === 'ml-dsa-65'
  let account: RawDerivedEd25519Account | RawNearMlDsaAccessKey
  if (mlDsa) {
    const mlDsaAccount = parseRawNearMlDsaAccessKey(prepared.value.account)
    if (payload.signingPublicKey === undefined || mlDsaAccount.chainId !== payload.chainId) {
      throw new Error('Prepared NEAR delegate action signer does not match')
    }
    account = mlDsaAccount
  } else {
    const ed25519Account = parseRawEd25519Account(prepared.value.account, 'near')
    assertPreparedNearAccount(
      ed25519Account,
      payload.chainId,
      payload.accountIndex,
      imported,
      undefined
    )
    account = ed25519Account
  }
  const rawSummary = readRecord(prepared.value.summary, 'PreparedNearDelegateAction.summary')
  if (mlDsa) {
    assertNearMlDsaSummaryBinding({
      accountKeyBinding: rawSummary.accountKeyBinding,
      signingImplicitAccountIdPresent: Object.prototype.hasOwnProperty.call(
        rawSummary,
        'signingImplicitAccountId'
      ),
      summaryPublicKey: rawSummary.signingPublicKey,
      primaryPublicKey: payload.signingPublicKey as string
    })
    assertExactKeys(
      rawSummary,
      [
        'chainId',
        'signerId',
        'receiverId',
        'signingPublicKey',
        'accountKeyBinding',
        'nonce',
        'maxBlockHeight',
        'signingHash',
        'totalDepositYocto',
        'actions'
      ],
      [],
      'NEAR delegate summary'
    )
  } else {
    assertExactKeys(
      rawSummary,
      [
        'chainId',
        'signerId',
        'receiverId',
        'signingPublicKey',
        'signingImplicitAccountId',
        'accountKeyBinding',
        'nonce',
        'maxBlockHeight',
        'signingHash',
        'totalDepositYocto',
        'actions'
      ],
      [],
      'NEAR delegate summary'
    )
    if (rawSummary.signingImplicitAccountId !== (account as RawDerivedEd25519Account).address) {
      throw new Error('Prepared NEAR delegate action signer does not match')
    }
  }
  if (
    rawSummary.chainId !== payload.chainId ||
    rawSummary.signingPublicKey !== account.publicKey ||
    rawSummary.signerId !== payload.delegateAction.signerId ||
    rawSummary.receiverId !== payload.delegateAction.receiverId ||
    rawSummary.nonce !== payload.delegateAction.nonce ||
    rawSummary.maxBlockHeight !== payload.delegateAction.maxBlockHeight
  ) {
    throw new Error('Prepared NEAR delegate action signer does not match')
  }
  const actions = await Promise.all(
    readArray(rawSummary.actions, 'actions', item => item, 100).map(nearAction)
  )
  const summary = parseSigningSummary(
    {
      schema: 'near.delegate-action.v1',
      chainId: payload.chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: rawSummary.signerId,
        publicKey: account.publicKey,
        items: [
          {
            receiverId: rawSummary.receiverId,
            nonce: rawSummary.nonce,
            maxBlockHeight: rawSummary.maxBlockHeight,
            signingHash: rawSummary.signingHash,
            totalDepositYocto: rawSummary.totalDepositYocto,
            actions
          }
        ]
      }
    },
    { family: 'near', chainId: payload.chainId, operation: 'transaction' }
  )
  return Object.freeze({
    rawRequestId: prepared.requestId,
    kind: payload.kind,
    account,
    prepared: preparedCommand(
      commandId,
      payload.chainId,
      'transaction',
      summary,
      await sha256(utf8Bytes(JSON.stringify(payload.delegateAction))),
      expiresAt
    )
  })
}

export async function adaptNearPreparedSigning(
  raw: unknown,
  payload: NearSigningPreparePayload,
  commandId: SigningCommandId,
  expiresAt: number,
  imported: boolean,
  pea?: NearPeaSigningBinding
): Promise<AdaptedNearPreparedSigning> {
  if ((payload.kind === 'pea-near-transaction' || payload.kind === 'pea-near-message') && !pea) {
    throw new Error('NEAR PEA signing binding is missing')
  }
  switch (payload.kind) {
    case 'near-transaction':
    case 'pea-near-transaction':
      return adaptNearTransaction(raw, payload, commandId, expiresAt, imported, pea)
    case 'near-nep413-message':
    case 'pea-near-message':
      return adaptNearMessage(raw, payload, commandId, expiresAt, imported, pea)
    case 'near-delegate-action':
      return adaptNearDelegateAction(raw, payload, commandId, expiresAt, imported)
  }
}

export function adaptNearSignedResult(
  kind: NearPendingSigningKind,
  raw: unknown,
  account: RawDerivedEd25519Account | RawNearMlDsaAccessKey
): SigningResult {
  switch (kind) {
    case 'near-transaction':
    case 'pea-near-transaction': {
      const signed = parseRawSignedNearTransaction(raw)
      return Object.freeze({
        kind: 'signed-payload',
        payload: Object.freeze({ encoding: 'base64', value: signed.signedTransaction }),
        transactionId: signed.transactionHash
      })
    }
    case 'near-nep413-message':
    case 'pea-near-message': {
      const signed = parseRawSignedNearMessage(raw)
      if (signed.publicKey !== account.publicKey)
        throw new Error('NEAR signed message public key mismatch')
      return Object.freeze({
        kind: 'signature',
        signature: Object.freeze({ encoding: 'base64', value: signed.signature }),
        publicKey: signed.publicKey,
        address: signed.accountId
      })
    }
    case 'near-delegate-action': {
      const signed = parseRawSignedNearDelegateAction(raw)
      return Object.freeze({
        kind: 'signed-payload',
        payload: Object.freeze({ encoding: 'base64', value: signed.signedDelegateAction })
      })
    }
  }
}
