import {
  readLegacyEvmOrder,
  readLegacyTransaction
} from '@/infrastructure/keyring/migration/legacy-signing-bindings'
import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseRheaSwapTransactionBinding } from '@/core/transactions/domain'
import { parseOmniPaymentTransaction } from '@/core/services/rhea-swap/rhea-swap-runtime'
import type { OmniReceiptStore } from '@/services/swap/omni-trade/account'

export interface RheaSwapPendingStore<Pending> {
  readonly get: (quoteHandle: string) => Promise<Pending | null>
  readonly list: () => Promise<readonly Pending[]>
  readonly put: (value: Pending) => Promise<void>
  readonly delete: (quoteHandle: string) => Promise<void>
}

export function readRheaSwapStoredString(value: unknown, label: string, maximum = 512): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value ||
    /[\u0000-\u001f\u007f-\u009f]/.test(value)
  ) {
    throw new Error(`${label} is invalid`)
  }
  return value
}

export function parseRheaReview(
  value: unknown,
  fields: readonly string[],
  optional: readonly string[]
) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid stored swap review')
  const record = value as Record<string, unknown>
  const required = [
    'schemaVersion',
    'quoteHandle',
    'executionId',
    'chainId',
    'sender',
    'scope',
    'payloadFingerprint',
    'expiresAt',
    'graphSuffix',
    'graphCreatedAt',
    'binding',
    ...fields
  ]
  const scope = record.scope
  if (
    record.schemaVersion !== 1 ||
    required.some(key => !Object.prototype.hasOwnProperty.call(record, key)) ||
    Object.keys(record).some(key => !required.includes(key) && !optional.includes(key)) ||
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    Object.keys(scope).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(scope, 'keyDomainId') ||
    !Object.prototype.hasOwnProperty.call(scope, 'accountId') ||
    !Number.isSafeInteger(record.expiresAt) ||
    (record.expiresAt as number) <= 0 ||
    !Number.isSafeInteger(record.graphCreatedAt) ||
    (record.graphCreatedAt as number) < 0
  ) {
    throw new Error('Invalid stored swap review fields')
  }
  const account = scope as Record<string, unknown>
  const payloadFingerprint = readRheaSwapStoredString(
    record.payloadFingerprint,
    'Swap fingerprint',
    64
  )
  const quoteHandle = readRheaSwapStoredString(record.quoteHandle, 'Swap quote handle', 160)
  const executionId = readRheaSwapStoredString(record.executionId, 'Swap execution', 160)
  const chainId = readRheaSwapStoredString(record.chainId, 'Swap chain', 64)
  const binding = parseRheaSwapTransactionBinding(record.binding)
  if (
    !/^[0-9a-f]{64}$/.test(payloadFingerprint) ||
    binding.quoteHandle !== quoteHandle ||
    binding.executionId !== executionId ||
    binding.origin.chainId !== chainId
  ) {
    throw new Error('Stored swap review does not match its binding')
  }
  return {
    record,
    review: {
      schemaVersion: 1 as const,
      quoteHandle,
      executionId,
      chainId,
      binding,
      payloadFingerprint,
      scope: Object.freeze({
        keyDomainId: parseKeyDomainId(account.keyDomainId),
        accountId: parseAccountId(account.accountId)
      }),
      expiresAt: record.expiresAt as number,
      graphSuffix: readRheaSwapStoredString(record.graphSuffix, 'Swap graph suffix', 80),
      graphCreatedAt: record.graphCreatedAt as number
    }
  }
}

export type StoredSwapReview = Readonly<ReturnType<typeof parseRheaReview>['review']>

const pendingPrefixes = {
  near: 'rhea_swap_near:',
  nearWrap: 'near_wrap_exchange:',
  solana: 'rhea_swap_solana:',
  evm: 'rhea_swap_signature:'
} as const

export async function pendingSwapQuoteHandles() {
  const reviewed = new Set<string>()
  const prefixes = Object.values(pendingPrefixes)
  for (const [key, value] of Object.entries(await chrome.storage.session.get(null))) {
    if (
      !prefixes.some(prefix => key.startsWith(prefix)) ||
      !value ||
      typeof value !== 'object' ||
      !('quoteHandle' in value) ||
      typeof value.quoteHandle !== 'string'
    )
      continue
    if (
      ('signedTransactions' in value &&
        Array.isArray(value.signedTransactions) &&
        value.signedTransactions.length > 0) ||
      ('signedTransaction' in value && typeof value.signedTransaction === 'string') ||
      ('signature' in value && typeof value.signature === 'string')
    )
      reviewed.add(value.quoteHandle)
  }
  return reviewed
}

function receiptKey(scope: string) {
  return `rhea_omni_mca:${encodeURIComponent(scope)}`
}

function parseReceipt(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Invalid MCA receipt')
  const record = value as Record<string, unknown>
  if (record.kind === 'creating')
    return {
      kind: 'creating' as const,
      depositAddress: readRheaSwapStoredString(record.depositAddress, 'MCA deposit address'),
      ...(record.transaction === undefined
        ? {}
        : { transaction: parseOmniPaymentTransaction(record.transaction) })
    }
  if (record.kind === 'upgrading')
    return {
      kind: 'upgrading' as const,
      mcaAccountId: readRheaSwapStoredString(record.mcaAccountId, 'MCA account'),
      ...(record.batchId === undefined
        ? {}
        : { batchId: readRheaSwapStoredString(record.batchId, 'MCA batch') })
    }
  throw new Error('Invalid MCA receipt')
}

export const omniReceiptStore: OmniReceiptStore = {
  async get(scope) {
    const key = receiptKey(scope)
    const value = (await chrome.storage.local.get(key))[key]
    return value === undefined ? null : parseReceipt(value)
  },
  async put(scope, receipt) {
    await chrome.storage.local.set({ [receiptKey(scope)]: parseReceipt(receipt) })
  },
  async delete(scope) {
    await chrome.storage.local.remove(receiptKey(scope))
  }
}

export class ChromeSessionRheaSwapPendingStore<
  Pending extends { readonly quoteHandle: string }
> implements RheaSwapPendingStore<Pending> {
  private readonly prefix: string
  private readonly parse: (value: unknown) => Pending

  constructor(kind: keyof typeof pendingPrefixes, parse: (value: unknown) => Pending) {
    this.prefix = pendingPrefixes[kind]
    const migrate =
      kind === 'evm' ? readLegacyEvmOrder : kind === 'solana' ? readLegacyTransaction : null
    this.parse = migrate ? value => parse(migrate(value)) : parse
  }

  async get(quoteHandle: string): Promise<Pending | null> {
    const key = this.key(quoteHandle)
    const value = (await chrome.storage.session.get(key))[key]
    if (value === undefined) return null
    const parsed = this.parse(value)
    if (parsed.quoteHandle !== quoteHandle) throw new Error('Stored swap review handle changed')
    return parsed
  }

  async list(): Promise<readonly Pending[]> {
    return Object.entries(await chrome.storage.session.get(null))
      .filter(([key]) => key.startsWith(this.prefix))
      .flatMap(([key, value]) => {
        try {
          const parsed = this.parse(value)
          return this.key(parsed.quoteHandle) === key ? [parsed] : []
        } catch {
          return []
        }
      })
  }

  async put(value: Pending): Promise<void> {
    const parsed = this.parse(value)
    await chrome.storage.session.set({ [this.key(parsed.quoteHandle)]: parsed })
  }

  async delete(quoteHandle: string): Promise<void> {
    await chrome.storage.session.remove(this.key(quoteHandle))
  }

  private key(quoteHandle: string): string {
    return `${this.prefix}${encodeURIComponent(readRheaSwapStoredString(quoteHandle, 'RHEA Swap quote handle', 160))}`
  }
}
