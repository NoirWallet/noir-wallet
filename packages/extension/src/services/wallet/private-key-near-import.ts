import { parseNearAccountId } from '@/core/chains/near/identifiers'

export function privateKeyNearImportMessages(input: {
  readonly privateKey: string
  readonly accountIds: readonly string[]
}): readonly {
  readonly type: 'IMPORT_PRIVATE_KEY_WALLET'
  readonly privateKey: string
  readonly chainFamily: 'near'
  readonly displayName: string
}[] {
  return Object.freeze(
    input.accountIds.map(accountId =>
      Object.freeze({
        type: 'IMPORT_PRIVATE_KEY_WALLET' as const,
        privateKey: input.privateKey,
        chainFamily: 'near' as const,
        displayName: parseNearAccountId(accountId)
      })
    )
  )
}
