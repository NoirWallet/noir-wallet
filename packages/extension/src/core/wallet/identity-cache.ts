import { SIGNING_ACCOUNT_INDEX } from '@/config/wallet'
import type { AccountData, Network } from '@/types'

export type IdentitySigningMode = 'derived' | 'current' | 'legacy_index0'

type CachedIdentity = {
  pubkey: string
  address: string
  originAddress?: string
  signingMode: IdentitySigningMode
}

const identityCache = new Map<string, Promise<CachedIdentity>>()

export async function fetchCachedIdentity(
  network: Network,
  walletId: string,
  account: AccountData,
  mode: IdentitySigningMode,
  getPublicKey: (
    accountIndex: number,
    addressIndex?: 0
  ) => Promise<{ pubkey: string; address: string }>
): Promise<CachedIdentity> {
  const { id, derivationIndex, addresses } = account
  const key = JSON.stringify([network, walletId, id, derivationIndex, addresses.transparent, mode])
  const cached = identityCache.get(key)
  if (cached) return cached

  const identity = Promise.all([
    getPublicKey(
      mode === 'derived' ? SIGNING_ACCOUNT_INDEX : derivationIndex,
      mode === 'legacy_index0' ? 0 : undefined
    ),
    mode === 'derived' ? getPublicKey(derivationIndex) : undefined
  ]).then(([{ pubkey, address }, main]) => {
    if (mode !== 'legacy_index0' && (main?.address ?? address) !== addresses.transparent) {
      throw new Error('Zcash public key does not match the authorized account')
    }
    return { pubkey, address, ...(main && { originAddress: main.address }), signingMode: mode }
  })
  identityCache.set(key, identity)
  try {
    return await identity
  } catch (error) {
    if (identityCache.get(key) === identity) identityCache.delete(key)
    throw error
  }
}

export function clearIdentityCache(walletId?: string, accountId?: string): void {
  if (!walletId) {
    identityCache.clear()
    return
  }

  for (const key of identityCache.keys()) {
    const [, cachedWalletId, cachedAccountId] = JSON.parse(key)
    if (cachedWalletId !== walletId) continue
    if (accountId && cachedAccountId !== accountId) continue
    identityCache.delete(key)
  }
}
