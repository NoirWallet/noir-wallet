import { SIGNING_ACCOUNT_INDEX } from '@/config/wallet'
import type { ZcashWalletCore } from '../zcash/wallet-core'
import type { Network } from '@/types'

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
  accountId: string,
  derivationIndex: number,
  mode: IdentitySigningMode,
  walletCore: ZcashWalletCore
): Promise<CachedIdentity> {
  const key = `${network}:${walletId}:${accountId}:${derivationIndex}:${mode}`
  const cached = identityCache.get(key)
  if (cached) return cached

  const identity = Promise.all([
    walletCore.getPublicKey(
      mode === 'derived' ? SIGNING_ACCOUNT_INDEX : derivationIndex,
      mode === 'legacy_index0' ? 0 : undefined
    ),
    mode === 'derived' ? walletCore.getPublicKey(derivationIndex) : undefined
  ]).then(([{ pubkey, address }, main]) => ({
    pubkey,
    address,
    originAddress: main?.address,
    signingMode: mode
  }))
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
    const parts = key.split(':')
    if (parts[1] !== walletId) continue
    if (accountId && parts[2] !== accountId) continue
    identityCache.delete(key)
  }
}
