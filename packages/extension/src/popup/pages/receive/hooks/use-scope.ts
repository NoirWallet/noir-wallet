import { useSearchParams } from 'react-router-dom'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useWalletStore } from '@/store/wallet-store'
import { readReceiveRoute } from '../route'
import {
  classifyReceiveEntry,
  resolveActivePublicReceiveScope,
  type ActivePublicReceiveScope,
  type ReceiveEntryKind
} from '../utils/scope'

export function useScope(): ReceiveEntryKind {
  const [params] = useSearchParams()
  return classifyReceiveEntry(readReceiveRoute(params))
}

export function useActivePublicScope(): ActivePublicReceiveScope {
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount, loading, error, contextChanging, refresh } = useActiveAccountNetworks()
  return resolveActivePublicReceiveScope({
    currentWalletId,
    currentAccountId,
    nativeAccount: activeAccount,
    loading,
    error,
    contextChanging,
    refresh
  })
}
