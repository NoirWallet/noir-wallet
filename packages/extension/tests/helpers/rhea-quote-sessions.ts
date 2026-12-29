import type {
  RheaSwapQuoteSessionRecord,
  RheaSwapQuoteSessionStore
} from '../../src/background/swap/rhea/rhea-swap-session-coordinator'

export class MemoryRheaSwapQuoteSessionStore implements RheaSwapQuoteSessionStore {
  private readonly records = new Map<string, RheaSwapQuoteSessionRecord>()

  async get(quoteHandle: string) {
    return this.records.get(quoteHandle) ?? null
  }

  async listUnreported() {
    return [...this.records.values()]
      .filter(record => record.submission && record.submission.reportStatus !== 'reported')
      .map(record => record.quoteHandle)
  }

  async clear() {
    this.records.clear()
  }

  async put(record: RheaSwapQuoteSessionRecord) {
    this.records.set(record.quoteHandle, record)
  }

  async delete(quoteHandle: string) {
    this.records.delete(quoteHandle)
  }
}
