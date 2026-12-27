import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { loadNearMessageKeyFacts } from '@/infrastructure/chains/near/access-keys/storage'
import {
  nearAccessKeyChainId,
  nearEd25519MessageBlocked
} from '@/core/chains/near/key-capabilities'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import type { ConfidentialOneClickViewerChoice } from '@/services/clients/crosschain-dex/protocol'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'

const storage = new IndexedDbStorageV2Repository()

function publicEvmViewer(
  snapshot: NonNullable<Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>>,
  walletId: string,
  accountId: string
): OneClickViewer | null {
  for (const candidate of snapshot.chainAccounts) {
    if (candidate.scope.keyDomainId !== walletId || candidate.scope.accountId !== accountId) {
      continue
    }
    if (!candidate.scope.chainId.startsWith('eip155:')) continue
    try {
      const binding = parseEvmAccountBinding(candidate, candidate.scope.chainId)
      return Object.freeze({
        chainFamily: 'evm',
        walletAddress: binding.address.toLowerCase(),
        signingMode: 'public'
      })
    } catch {
      continue
    }
  }
  return null
}

export async function loadConfidentialViewerChoice(input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string | null
}): Promise<ConfidentialOneClickViewerChoice> {
  const snapshot = await readActiveStorageV2Snapshot(storage)
  const nearAccount = snapshot?.chainAccounts.find(
    candidate =>
      candidate.scope.keyDomainId === input.walletId &&
      candidate.scope.accountId === input.accountId &&
      (candidate.scope.chainId === 'near:mainnet' || candidate.scope.chainId === 'near:testnet')
  )
  const chainId = nearAccount?.scope.chainId
  const nearAccountId =
    nearAccount?.identity.kind === 'account-identifier'
      ? nearAccount.identity.value
      : input.nearAccountId
  const nearChainId = chainId ? nearAccessKeyChainId(chainId) : null
  const facts = nearChainId
    ? await loadNearMessageKeyFacts({
        walletId: input.walletId,
        accountId: input.accountId,
        chainId: nearChainId,
        nearAccountId
      })
    : null
  return Object.freeze({
    blocked: facts ? nearEd25519MessageBlocked(facts) : false,
    nearAccountId,
    evmViewer: snapshot ? publicEvmViewer(snapshot, input.walletId, input.accountId) : null
  })
}
