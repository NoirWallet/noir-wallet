import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { backgroundState } from '../bootstrap/runtime-state'
import { walletStorageRepository } from '../bootstrap/context'

export async function readActiveWalletScope() {
  if (backgroundState.networkRestartRequired) return null
  const active = (await readActiveStorageV2Snapshot(walletStorageRepository))?.manifest
    .activeAccount
  return active ? { ...active, network: DEFAULT_NETWORK } : null
}
