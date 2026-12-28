import type { Network } from '@/types'
import { buildAccountKey } from '@/core/wallet/account-scope'

export type ImportedAccountPreferences = Readonly<Record<string, true>>

export function importedAccountPreferenceKeys(
  network: Network,
  walletId: string,
  accountId: string
) {
  const scope = buildAccountKey(network, walletId, accountId)
  return { isPinned: `${scope}:pinned`, isHidden: `${scope}:hidden` }
}

export function importedAccountFlags(
  network: Network,
  walletId: string,
  accountId: string,
  preferences?: ImportedAccountPreferences
) {
  const keys = importedAccountPreferenceKeys(network, walletId, accountId)
  return { isPinned: !!preferences?.[keys.isPinned], isHidden: !!preferences?.[keys.isHidden] }
}

export function parseImportedAccountPreferences(value: unknown): ImportedAccountPreferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([scopeKey, enabled]) => scopeKey.length > 0 && scopeKey.length <= 512 && enabled === true
      )
      .slice(0, 512)
  )
}
