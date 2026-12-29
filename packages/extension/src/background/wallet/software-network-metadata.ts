import type { Network } from '@/types'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  createSoftwareAccountPlanner,
  deriveSoftwareAccountMetadata,
  prepareCurrentAccountSync
} from '../chains/software-network-accounts'
import { zcashNetworkMetadata } from '../bootstrap/chain-runtime'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { rehydrateWalletStore, useWalletStore, flushWalletStore } from '@/store/wallet-store'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'

export async function prepareSoftwareWalletNetworkMetadata(
  target: Network
): Promise<string | undefined> {
  await rehydrateWalletStore()
  const wallets = useWalletStore
    .getState()
    .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
  const switching =
    target !== DEFAULT_NETWORK || target !== useWalletStore.getState().currentNetwork
  if (!wallets.length) {
    if (switching) {
      useWalletStore.getState().setCurrentNetwork(target)
      await flushWalletStore()
    }
    return
  }
  const planAccount = await createSoftwareAccountPlanner(target, switching)
  const metadata: NetworkAccountMetadataInput[] = []
  let boundWalletId: string | undefined
  let projectionChanged = switching

  for (const wallet of wallets) {
    const pending = []
    for (const account of wallet.accounts) {
      const plan = await planAccount(wallet.id, account)
      if (plan) pending.push(plan)
    }
    if (!pending.length) continue
    if (!(await credentialSession.bindZcashCredential(wallet.id))) {
      throw new Error('The Wallet credential session expired. Unlock and try again.')
    }
    boundWalletId = wallet.id
    const zcashAddresses = await zcashNetworkMetadata.deriveSoftwareWalletAddresses(
      wallet.id,
      target,
      new Set(pending.map(item => item.account.id))
    )
    for (const plan of pending) {
      metadata.push(
        await deriveSoftwareAccountMetadata(
          wallet.id,
          target,
          plan,
          zcashAddresses[plan.account.id]
        )
      )
    }
  }
  if (metadata.length > 0) {
    const result = await credentialLifecycle.synchronizeNetworkAccountMetadata(metadata)
    if (result.status === 'storage-v2-inactive') throw new Error('Storage V2 is not active')
    for (const { keyDomainId, accountId, accountIndex, zcashAddresses: zcash } of metadata) {
      const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
      if (!account || account.derivationIndex !== accountIndex)
        throw new Error('Wallet account changed during metadata synchronization')
      const existing = account.networkAddresses?.[target]
      if (
        existing &&
        existing.fullUnified === zcash.fullUnified &&
        existing.shielded === zcash.shielded &&
        existing.transparent === zcash.transparent &&
        existing.transparentAddressIndex === zcash.transparentAddressIndex &&
        existing.bonsai === zcash.bonsai &&
        account.networkBirthdayHeights?.[target] !== undefined
      )
        continue
      projectionChanged = true
      useWalletStore.getState().updateAccountInWallets(keyDomainId, accountId, {
        networkAddresses: {
          ...account.networkAddresses,
          [target]: zcash
        },
        networkBirthdayHeights: {
          ...account.networkBirthdayHeights,
          [target]: account.networkBirthdayHeights?.[target] ?? 0
        }
      })
    }
  }
  if (projectionChanged) {
    useWalletStore.getState().setCurrentNetwork(target)
    await flushWalletStore()
  }
  return boundWalletId
}

export async function synchronizeCurrentSoftwareWalletNetworkMetadata(): Promise<void> {
  if (!(await prepareCurrentAccountSync(DEFAULT_NETWORK))) return
  const boundWalletId = await prepareSoftwareWalletNetworkMetadata(DEFAULT_NETWORK)
  const currentWalletId = useWalletStore.getState().currentWalletId
  if (!boundWalletId || boundWalletId === currentWalletId) return
  const currentWallet = currentWalletId
    ? useWalletStore.getState().getWallet(currentWalletId)
    : null
  if (
    currentWalletId &&
    !isZcashHardwareKeySource(currentWallet?.keySource) &&
    !(await credentialSession.bindZcashCredential(currentWalletId))
  ) {
    throw new Error('Unable to restore the active Zcash credential binding')
  }
}
