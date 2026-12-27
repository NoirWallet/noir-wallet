import { useEffect, useState } from 'react'
import { NEAR_FULL_ACCESS_KEYS_STORAGE_KEY } from '@/core/chains/near/access-keys/store'
import { nearAccessKeyChainId, type NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { loadNearMessageKeyFacts } from '@/infrastructure/chains/near/access-keys/storage'
import type { AccountNetworksView } from '@/services/account/account-networks-client'

function nearAccount(account: AccountNetworksView | null | undefined) {
  const network = account?.networks.find(
    candidate => candidate.chain.id === 'near:mainnet' || candidate.chain.id === 'near:testnet'
  )
  if (!network) return null
  const chainId = nearAccessKeyChainId(network.chain.id)
  if (!chainId) return null
  const nearAccountId =
    network.addresses.find(address => address.preferredForReceive)?.value ??
    network.addresses[0]?.value ??
    null
  return { chainId, nearAccountId }
}

export function useNearMessageKeyFacts(
  account: AccountNetworksView | null | undefined
): NearMessageKeyFacts | null {
  const [facts, setFacts] = useState<NearMessageKeyFacts | null>(null)
  const walletId = account?.walletId
  const accountId = account?.accountId
  const located = nearAccount(account)
  const chainId = located?.chainId
  const nearAccountId = located?.nearAccountId ?? null
  useEffect(() => {
    if (!walletId || !accountId || !chainId) {
      setFacts(null)
      return
    }
    let cancelled = false
    const load = () => {
      void loadNearMessageKeyFacts({
        walletId,
        accountId,
        chainId,
        nearAccountId
      })
        .then(next => {
          if (!cancelled) setFacts(next)
        })
        .catch(() => {
          if (!cancelled) setFacts(null)
        })
    }
    load()
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (
        area === 'local' &&
        Object.prototype.hasOwnProperty.call(changes, NEAR_FULL_ACCESS_KEYS_STORAGE_KEY)
      ) {
        load()
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      cancelled = true
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [walletId, accountId, chainId, nearAccountId])
  return facts
}
