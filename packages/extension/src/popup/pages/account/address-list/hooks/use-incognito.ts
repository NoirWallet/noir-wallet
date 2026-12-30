import { useEffect, useMemo, useState } from 'react'
import { useDAppExecutionMode } from '@/popup/hooks/useDAppExecutionMode'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useIncognitoSetupResume } from '@/popup/hooks/useIncognitoSetupResume'
import { incognitoPresentation } from '@/services/account/account-network-presentation'
import { manageableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { useWalletStore } from '@/store/wallet-store'
import {
  groupVisibleNetworks,
  missingManageableFamilies,
  type AddressMode
} from '../utils/networks'
import type { ReadyAddressListScope } from './use-scope'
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
  const [selectedMode, setMode] = useState<AddressMode | null>(
    requestedIncognito ? 'private' : null
  )
  const availableFamilies = useMemo(manageableSoftwareAccountFamilies, [])
  const incognitoSetup = useIncognitoSetup(network, walletId, accountId, incognito.canSetup)
  const { showAddresses, canStartSetup } = incognitoPresentation(incognito, incognitoSetup.status)
  const resumeIncognitoSetup = useIncognitoSetupResume(!loading)
  const defaultMode = !receive && executionMode.state?.mode === 'private' ? 'private' : 'public'
  const addressMode = showAddresses ? (selectedMode ?? defaultMode) : 'public'
  const canManageNetworks = catalog.catalogAccount
    ? catalog.catalogAccount.walletSource.kind === 'software'
    : Boolean(
        wallet && account && (wallet.keySource === undefined || wallet.keySource === 'software')
      )
  const missingFamilies = missingManageableFamilies({
    account: canManageNetworks ? account : undefined,
    network,
    availableFamilies,
    query: networkQuery
  })
  const groups = useMemo(
    () =>
      groupVisibleNetworks({
        networks: catalog.catalogAccount?.networks ?? [],
        incognitoNetworks: incognito.networks,
        addressMode,
        query: networkQuery
      }),
    [addressMode, catalog.catalogAccount, incognito.networks, networkQuery]
  )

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
    canManageNetworks,
    missingFamilies,
    groups,
    extendIncognito,
    reload
  }
}
