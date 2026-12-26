import { useEffect, useMemo, useState } from 'react'
import { useDAppExecutionMode } from '@/popup/hooks/useDAppExecutionMode'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useIncognitoSetupResume } from '@/popup/hooks/useIncognitoSetupResume'
import { incognitoPresentation } from '@/popup/services/account-network-presentation'
import { manageableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { useWalletStore } from '@/store/wallet-store'
import {
  canManageSoftwareNetworks,
  filterVisibleNetworks,
  groupVisibleNetworks,
  missingManageableFamilies
} from '../utils/networks'
import type { ReadyAddressListScope } from '../utils/scope'
import type { useCatalog } from './use-catalog'

export function useIncognito(
  scope: ReadyAddressListScope,
  catalog: ReturnType<typeof useCatalog>,
  hidePrivateAddresses: () => void
) {
  const { walletId, accountId, network, receive, active, requestedIncognito } = scope
  const account = useWalletStore(state => state.getAccount(walletId, accountId))
  const wallet = useWalletStore(state => state.wallets.find(item => item.id === walletId))
  const executionMode = useDAppExecutionMode(!receive && active, walletId, accountId, network)
  const { incognito, loading, reload } = catalog
  const [verification, setVerification] = useState<'idle' | 'pending' | 'failed'>('idle')
  const [networkQuery, setNetworkQuery] = useState('')
  const [selectedMode, setMode] = useState<'public' | 'private' | null>(
    requestedIncognito ? 'private' : null
  )
  const availableFamilies = useMemo(manageableSoftwareAccountFamilies, [])
  const incognitoSetup = useIncognitoSetup(network, walletId, accountId, incognito.canSetup)
  const { showAddresses, canStartSetup } = incognitoPresentation(incognito, incognitoSetup.status)
  const resumeIncognitoSetup = useIncognitoSetupResume(!loading)
  const defaultMode = !receive && executionMode.state?.mode === 'private' ? 'private' : 'public'
  const addressMode = showAddresses ? (selectedMode ?? defaultMode) : 'public'
  const canManage = canManageSoftwareNetworks(wallet, account)
  const missingFamilies = missingManageableFamilies({
    canManage,
    account,
    network,
    availableFamilies,
    addFamily: incognito.addFamily,
    query: networkQuery
  })
  const groups = useMemo(
    () =>
      groupVisibleNetworks(
        filterVisibleNetworks({
          networks: catalog.catalogAccount?.networks ?? [],
          incognitoNetworks: incognito.networks,
          addressMode,
          query: networkQuery
        }),
        addressMode
      ),
    [addressMode, catalog.catalogAccount, incognito.networks, networkQuery]
  )

  useEffect(() => {
    setMode(requestedIncognito ? 'private' : null)
  }, [walletId, accountId, requestedIncognito])

  useEffect(() => {
    if (showAddresses) return
    hidePrivateAddresses()
  }, [showAddresses, hidePrivateAddresses])

  const extendIncognito = async () => {
    setVerification('pending')
    const completed = await incognitoSetup.complete().catch(() => false)
    setVerification(completed ? 'idle' : 'failed')
    reload()
  }

  return {
    verification,
    networkQuery,
    setNetworkQuery,
    addressMode,
    setMode,
    showAddresses,
    canStartSetup,
    incognitoSetup,
    resumeIncognitoSetup,
    incognito,
    missingFamilies,
    groups,
    extendIncognito,
    reload
  }
}
