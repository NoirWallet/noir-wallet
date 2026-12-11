import { parseNearAccountId } from '@/core/chains/near/identifiers'

export function privateKeyNearImportMessages(input: {
  readonly privateKey: string
  readonly accountIds: readonly string[]
}): readonly {
  readonly type: 'credentials/private-key'
  action: 'import'
  readonly privateKey: string
  readonly chainFamily: 'near'
  readonly displayName: string
}[] {
  return Object.freeze(
    input.accountIds.map(accountId =>
      Object.freeze({
        type: 'credentials/private-key',
        action: 'import' as const,
        privateKey: input.privateKey,
        chainFamily: 'near' as const,
        displayName: parseNearAccountId(accountId)
      })
    )
  )
}
