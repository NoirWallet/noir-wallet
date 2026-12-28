import { resolveKeyDomain } from '@/core/accounts/application/key-source-chain-policy'
import type { ChainAccountScope, Recovery, Resync, Rotation } from '@/core/chains/contracts/account'
import { getZcashChainId, type AddressGatedChainRegistry } from '@/core/chains/registry'
import { resolveChainAccount } from '@/core/chains/registry/account'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import type { Network } from '@/types'

interface ZcashCommandContext {
  readonly network: Network
  readonly chains: AddressGatedChainRegistry
  readonly repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readonly isNetworkEnabled: (scope: ChainAccountScope) => Promise<boolean>
}

export function createZcashCommands(context: ZcashCommandContext) {
  const { network, chains, repository } = context
  const chainId = getZcashChainId(network)

  async function authorize(keyDomainId: string, accountId: string, command: 'rotate' | 'resync') {
    const scope = { network, chainId, keyDomainId, accountId }
    const snapshot = await readActiveStorageV2Snapshot(repository)
    const active = snapshot?.manifest.activeAccount
    if (!snapshot || active?.keyDomainId !== keyDomainId || active.accountId !== accountId) {
      throw new Error('Active account changed. Review this action again.')
    }
    const account = snapshot.accounts.find(
      item => item.keyDomainId === keyDomainId && item.id === accountId
    )
    if (!account) throw new Error('Active account metadata is unavailable')
    const { source } = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
    const enabled = source.kind !== 'software' || (await context.isNetworkEnabled(scope))
    const chain = resolveChainAccount(chains, { ...scope, source, enabled }, 'zcash')
    if (!chain || (command === 'rotate' && !chain.capabilities.address.supportsRotation)) {
      throw new Error('Zcash operation is unavailable for this account')
    }
  }

  return {
    async rotate<Result>(
      walletId: string,
      accountId: string,
      assertActive: (walletId: string, accountId: string) => Promise<void>,
      rotation: Rotation<Result>
    ) {
      await assertActive(walletId, accountId)
      await authorize(walletId, accountId, 'rotate')
      await rotation.prepare(walletId, accountId)
      return rotation.rotate(walletId, accountId)
    },
    async resync<Scope extends Recovery>({
      recovery,
      birthdayHeight,
      schedule,
      resync
    }: Resync<Scope>) {
      const { walletId, accountId } = recovery
      await recovery.assertCurrent()
      await authorize(walletId, accountId, 'resync')
      if (
        recovery.network !== network ||
        recovery.walletId !== walletId ||
        recovery.accountId !== accountId
      ) {
        throw new Error('Zcash recovery scope does not match the active account')
      }
      await schedule(walletId, () => resync(recovery, birthdayHeight))
    }
  }
}
