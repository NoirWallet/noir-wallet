import { useState } from 'react'
import {
  toggleMultichainConnectionAccount,
  type MultichainConnectionAccount,
  type MultichainConnectionAccountOption,
  type MultichainConnectionScope
} from '@/popup/services/dapp-connection-presentation'
import { isRequiredAccountOption } from '../utils/accounts'

export function useSelection(input: {
  readonly data: any
  readonly selectedIds: string[]
  readonly setSelectedIds: (value: string[] | ((previous: string[]) => string[])) => void
  readonly selectedScopes: Record<string, string[]>
  readonly setSelectedScopes: (
    value:
      | Record<string, string[]>
      | ((previous: Record<string, string[]>) => Record<string, string[]>)
  ) => void
}) {
  const [editingAccounts, setEditingAccounts] = useState(false)

  const toggleAccount = (id: string) => {
    if (isRequiredAccountOption(input.data.accounts, id)) return
    input.setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const toggleScopeAccount = (
    scope: MultichainConnectionScope,
    account: MultichainConnectionAccountOption
  ) => {
    if (account.required) return
    input.setSelectedScopes(previous => {
      const selected = previous[scope.chainId] ?? []
      return {
        ...previous,
        [scope.chainId]: selected.includes(account.id)
          ? selected.filter(id => id !== account.id)
          : [...selected, account.id]
      }
    })
  }

  const toggleMultichainAccount = (account: MultichainConnectionAccount) => {
    input.setSelectedScopes(previous => toggleMultichainConnectionAccount(account, previous))
  }

  return {
    selectedIds: input.selectedIds,
    setSelectedIds: input.setSelectedIds,
    selectedScopes: input.selectedScopes,
    setSelectedScopes: input.setSelectedScopes,
    editingAccounts,
    setEditingAccounts,
    toggleAccount,
    toggleScopeAccount,
    toggleMultichainAccount
  }
}
