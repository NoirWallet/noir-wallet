import { parseChainId } from '@/core/chains/registry'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import type { NearReadRpc } from '@/infrastructure/chains/near'
import type { NativeDevice } from '@/infrastructure/keyring/multichain/native-signing-commands'
import {
  deviceOperations,
  hardwareOperations,
  hardwarePrivateEnabled
} from '@/core/keyring/domain/hardware-capabilities'
import { reportInlineSigningFailure } from '@/lib/inline-signing'
import {
  NearMultichainSigningClient,
  readNearFullAccessKey
} from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  SolanaMultichainSigningClient,
  type SolanaMultichainSigningClientOptions
} from '@/infrastructure/keyring/multichain/solana-signing-client'
import { credentialSession } from '../../wallet/credential-session'
import { signingAdapter, type RegisteredDevice } from '../../hardware/registry'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'

async function activeSnapshot() {
  if (!(await credentialSession.hasUnlockSession())) throw new Error('Wallet is locked')
  const storage = new IndexedDbStorageV2Repository()
  const pointer = await storage.getActivePointer()
  const snapshot = pointer ? await storage.getSnapshot(pointer.generationId) : null
  if (
    !snapshot ||
    snapshot.manifest.status !== 'verified' ||
    snapshot.manifest.generationId !== pointer?.generationId ||
    snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint
  )
    throw new Error('Active signing account changed')
  return snapshot
}

export function bindNativeDevice<Request, Response>(
  family: 'solana' | 'near',
  resolve: (vendor: string) => RegisteredDevice<NativeDevice<Request, Response>> | undefined,
  loadSnapshot: () => Promise<StorageV2Snapshot> = activeSnapshot
): NativeDevice<Request, Response> {
  return {
    async resolveAccount(domain, chainId, index, mode = 'main') {
      const snapshot = await loadSnapshot()
      const source = snapshot.keyDomains.find(item => item.id === domain)?.source
      if (
        snapshot.manifest.activeAccount?.keyDomainId !== domain ||
        !source ||
        parseChainId(chainId).namespace !== family
      )
        throw new Error('Active signing account changed')
      if (source.kind !== 'hardware') return null
      const adapter = resolve(source.vendor)
      const operations = hardwareOperations(source, family)
      if (!adapter || (!operations?.transaction && !operations?.message))
        throw new Error('Unsupported hardware signing account')
      if (mode === 'private' && !hardwarePrivateEnabled(operations))
        throw new Error('Private signing unsupported')
      const account = await adapter.resolveAccount(domain, chainId, index, snapshot, mode)
      if (
        !account ||
        (account.mode ?? 'main') !== mode ||
        account.accountId !== snapshot.manifest.activeAccount.accountId
      )
        throw new Error('Device account changed')
      return Object.freeze({ ...account, bindingId: source.vendor })
    },
    requestSignature(request, binding, account) {
      const adapter = account.bindingId && resolve(account.bindingId)
      if (!adapter) throw new Error('Device binding expired')
      const operation = binding.summary.operation === 'message' ? 'message' : 'transaction'
      if (!deviceOperations(account.bindingId, family)?.[operation])
        throw new Error('Unsupported hardware signing operation')
      return adapter.requestSignature(request, binding, account)
    },
    reportFailure: reportInlineSigningFailure
  }
}
export function createSolanaSigner(rpc?: SolanaMultichainSigningClientOptions['rpc']) {
  return new SolanaMultichainSigningClient({
    credentials: credentialSession,
    rpc,
    device: bindNativeDevice('solana', vendor => signingAdapter(vendor)?.solana)
  })
}

export function createNearSigner(rpc?: Pick<NearReadRpc, 'getAccessKey'>) {
  return new NearMultichainSigningClient({
    credentials: credentialSession,
    device: bindNativeDevice('near', vendor => signingAdapter(vendor)?.near),
    readAccessKey:
      rpc &&
      readNearFullAccessKey((accountId, publicKey, signal) =>
        rpc.getAccessKey(accountId, publicKey, signal)
      )
  })
}
