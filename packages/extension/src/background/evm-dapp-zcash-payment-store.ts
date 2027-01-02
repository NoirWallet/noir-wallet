import { SerialTaskQueue } from '@/lib/async-utils'
import type { ZcashFundingScope } from './task-funding-loop'

const PREFIX = 'evm_dapp_zcash_payment:'
const INDEX_KEY = `${PREFIX}index`
const MAX_RECORDS = 40
// As long as the wallet keeps the quote itself.
export const ZCASH_PAYMENT_RETENTION_MS = 24 * 60 * 60_000

type ZcashPaymentPhase = 'sending' | 'confirming' | 'swapping' | 'delivered' | 'refunded' | 'failed'

export interface ZcashPaymentRecord {
  readonly schemaVersion: 1
  // SHA-256 of the site, the account and the exact payment.
  readonly id: string
  readonly quoteId: string
  readonly scope: ZcashFundingScope
  readonly phase: ZcashPaymentPhase
  // 1Click noticed the payment before its block.
  readonly seen?: true
  readonly times?: Partial<Readonly<Record<ZcashPaymentPhase, number>>>
  readonly destinationHash?: string
  // The site has its answer, so the same request is a new payment.
  readonly answered?: true
  readonly approvalData: Readonly<Record<string, unknown>>
  readonly createdAt: number
}

export interface ZcashPaymentStore {
  readonly get: (id: string) => Promise<ZcashPaymentRecord | null>
  readonly list: () => Promise<readonly ZcashPaymentRecord[]>
  readonly put: (record: ZcashPaymentRecord) => Promise<void>
  readonly update: (
    id: string,
    quoteId: string,
    changes: Partial<Pick<ZcashPaymentRecord, 'phase' | 'destinationHash' | 'seen' | 'answered'>>
  ) => Promise<void>
  readonly remove: (id: string) => Promise<void>
}

export function zcashPaymentStorageKey(id: string): string {
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('ZEC payment ID is invalid')
  return `${PREFIX}${id}`
}

function parseZcashPaymentRecord(value: unknown): ZcashPaymentRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as ZcashPaymentRecord
  const { scope, approvalData } = record
  const isId = (id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 160
  return record.schemaVersion === 1 &&
    typeof record.id === 'string' &&
    /^[0-9a-f]{64}$/.test(record.id) &&
    isId(record.quoteId) &&
    typeof scope === 'object' &&
    scope !== null &&
    (scope.network === 'mainnet' || scope.network === 'testnet') &&
    isId(scope.keyDomainId) &&
    isId(scope.accountId) &&
    ['sending', 'confirming', 'swapping', 'delivered', 'refunded', 'failed'].includes(
      record.phase
    ) &&
    (record.destinationHash === undefined ||
      (typeof record.destinationHash === 'string' &&
        /^0x[0-9a-f]{64}$/.test(record.destinationHash))) &&
    (record.phase !== 'delivered' || record.destinationHash !== undefined) &&
    typeof approvalData === 'object' &&
    approvalData !== null &&
    Number.isSafeInteger(record.createdAt)
    ? record
    : null
}

/** Site payments in extension storage, so that closing the browser never loses one. */
export class ChromeZcashPaymentStore implements ZcashPaymentStore {
  private readonly queue = new SerialTaskQueue()

  get = async (id: string): Promise<ZcashPaymentRecord | null> => {
    const key = zcashPaymentStorageKey(id)
    return parseZcashPaymentRecord((await chrome.storage.local.get(key))[key])
  }

  list = async (): Promise<readonly ZcashPaymentRecord[]> => {
    const records = await Promise.all((await this.ids()).map(this.get))
    return records.filter(record => record !== null)
  }

  put = (record: ZcashPaymentRecord): Promise<void> =>
    this.queue.run(async () => {
      const now = Date.now()
      const kept: string[] = []
      const stale: string[] = []
      for (const id of await this.ids()) {
        if (id === record.id) continue
        const other = await this.get(id)
        if (!other || now - other.createdAt > ZCASH_PAYMENT_RETENTION_MS) stale.push(id)
        else kept.push(id)
      }
      if (kept.length >= MAX_RECORDS) throw new Error('Too many ZEC payments are in progress')
      await chrome.storage.local.set({
        [zcashPaymentStorageKey(record.id)]: record,
        [INDEX_KEY]: [...kept, record.id]
      })
      if (stale.length > 0) await chrome.storage.local.remove(stale.map(zcashPaymentStorageKey))
    })

  update: ZcashPaymentStore['update'] = (id, quoteId, changes) =>
    this.queue.run(async () => {
      const record = await this.get(id)
      // A newer payment for the same request owns the record now.
      if (!record || record.quoteId !== quoteId) return
      const times =
        changes.phase && changes.phase !== record.phase
          ? { ...record.times, [changes.phase]: Date.now() }
          : record.times
      await chrome.storage.local.set({
        [zcashPaymentStorageKey(id)]: { ...record, ...changes, ...(times ? { times } : {}) }
      })
    })

  remove = (id: string): Promise<void> =>
    this.queue.run(async () => {
      await chrome.storage.local.set({
        [INDEX_KEY]: (await this.ids()).filter(item => item !== id)
      })
      await chrome.storage.local.remove(zcashPaymentStorageKey(id))
    })

  private async ids(): Promise<readonly string[]> {
    const value = (await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY]
    return Array.isArray(value)
      ? value.filter(id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))
      : []
  }
}
