import { readNearAccessKeyScope } from './access-keys/store'
import type { NearAccessKeyChainId, NearAccessKeyScheme } from './access-keys/model'
import { nearMessageKeyFactsFromRecords, type NearMessageKeyFacts } from './key-capabilities'

export async function loadNearMessageKeyFacts(input: {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly nearAccountId: string | null
  readonly privateKeyScheme?: NearAccessKeyScheme | null
}): Promise<NearMessageKeyFacts> {
  const scope = await readNearAccessKeyScope(input.walletId, input.accountId, input.chainId)
  return nearMessageKeyFactsFromRecords({
    nearAccountId: input.nearAccountId,
    privateKeyScheme: input.privateKeyScheme,
    records: scope.records,
    primaryPublicKey: scope.primaryPublicKey
  })
}
