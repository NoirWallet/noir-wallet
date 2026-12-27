import {
  createNearAccessKeyStore,
  type NearAccessKeyStoragePort
} from '@/core/chains/near/access-keys/store'
import type {
  NearAccessKeyChainId,
  NearAccessKeyScheme
} from '@/core/chains/near/access-keys/model'
import {
  nearMessageKeyFactsFromRecords,
  type NearMessageKeyFacts
} from '@/core/chains/near/key-capabilities'
import { withMetadataLock } from '@/lib/wallet-metadata-storage'

export const chromeNearAccessKeyStorage: NearAccessKeyStoragePort = Object.freeze({
  async get(keys: readonly string[]): Promise<Readonly<Record<string, unknown>>> {
    const stored = await chrome.storage.local.get([...keys])
    const result: Record<string, unknown> = {}
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
    }
    return result
  },
  async set(values: Readonly<Record<string, unknown>>): Promise<void> {
    await chrome.storage.local.set({ ...values })
  }
})

export const nearAccessKeys = createNearAccessKeyStore(chromeNearAccessKeyStorage, withMetadataLock)

export async function loadNearMessageKeyFacts(input: {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly nearAccountId: string | null
  readonly privateKeyScheme?: NearAccessKeyScheme | null
}): Promise<NearMessageKeyFacts> {
  const scope = await nearAccessKeys.readScope({
    walletId: input.walletId,
    accountId: input.accountId,
    chainId: input.chainId
  })
  return nearMessageKeyFactsFromRecords({
    nearAccountId: input.nearAccountId,
    privateKeyScheme: input.privateKeyScheme,
    records: scope.records,
    primaryPublicKey: scope.primaryPublicKey
  })
}
