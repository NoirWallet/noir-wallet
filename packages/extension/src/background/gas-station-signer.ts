import type { ChainId } from '@/core/chains/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { noirIdentityMessage, type NoirIdentityIntent } from '@/core/worker/noir-identity-signing'
import { forwardKeyringRpcToOffscreen } from '@/core/worker/client'
import type { RPCSchema } from '@/core/worker/types'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { Network } from '@/types'
import { credentialSession } from './credential-session'
import {
  gasStationSignerFields,
  resolveGasStationPrimaryAccountFromSnapshot,
  resolveGasStationSignerFromSnapshot,
  type GasStationIdentityProof,
  type GasStationSigner
} from './gas-station-signer-model'

export {
  gasStationSignerFields,
  resolveGasStationPrimaryAccountFromSnapshot,
  resolveGasStationSignerFromSnapshot,
  supportsGasStationSigning,
  type GasStationIdentityProof,
  type GasStationSigner
} from './gas-station-signer-model'

const repository = new IndexedDbStorageV2Repository()
const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
let identityOperation: Promise<void> = Promise.resolve()

function serializeIdentity<T>(work: () => Promise<T>): Promise<T> {
  const task = identityOperation.then(work, work)
  identityOperation = task.then(
    () => {},
    () => {}
  )
  return task
}

export async function resolvePrimaryGasStationSigner(
  network: Network,
  storage: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'> = repository
): Promise<{
  readonly keyDomainId: string
  readonly accountId: string
  readonly signer: GasStationSigner
}> {
  const snapshot = await readActiveStorageV2Snapshot(storage)
  if (!snapshot?.manifest.activeAccount) {
    throw new Error('Active account changed during Gas Station signing')
  }
  const primary = resolveGasStationPrimaryAccountFromSnapshot(snapshot)
  return {
    ...primary,
    signer: resolveGasStationSignerFromSnapshot(
      snapshot,
      primary.keyDomainId,
      primary.accountId,
      network
    )
  }
}

export async function resolveActiveGasStationSigner(
  keyDomainId: string,
  network: Network,
  storage: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'> = repository
): Promise<GasStationSigner> {
  const snapshot = await readActiveStorageV2Snapshot(storage)
  const active = snapshot?.manifest.activeAccount
  if (!snapshot || !active || active.keyDomainId !== keyDomainId) {
    throw new Error('Active account changed during Gas Station signing')
  }
  return resolveGasStationSignerFromSnapshot(snapshot, keyDomainId, active.accountId, network)
}

export async function deriveEvmGasStationPrivateAddress(
  keyDomainId: string,
  addressIndex: number
): Promise<string> {
  const pea = await evmSigner.deriveGlobalPea(parseKeyDomainId(keyDomainId), addressIndex)
  return pea.address
}

export async function signEvmGasStationMessage(input: {
  readonly keyDomainId: string
  readonly chainId: ChainId
  readonly addressIndex: number
  readonly address: string
  readonly message: string
  readonly privateExecution?: boolean
}): Promise<string> {
  const key = parseKeyDomainId(input.keyDomainId)
  const address = input.address.toLowerCase()
  const prepared = await evmSigner.prepare(key, {
    kind: input.privateExecution ? 'pea-evm-personal-message' : 'evm-personal-message',
    chainId: input.chainId,
    addressIndex: input.addressIndex,
    message: new TextEncoder().encode(input.message)
  })
  let consumed = false
  try {
    if (
      prepared.execution.kind !== 'internal' ||
      prepared.summary.schema !== 'evm.personal-message.v1' ||
      prepared.summary.fields.signer.toLowerCase() !== address ||
      prepared.summary.review.level === 'blocked' ||
      prepared.expiresAt <= Date.now()
    ) {
      throw new Error('EVM Gas Station signature unavailable')
    }
    const signed = await evmSigner.confirm(key, prepared.commandId)
    consumed = true
    if (
      signed.kind !== 'signature' ||
      signed.signature.encoding !== 'hex' ||
      signed.address?.toLowerCase() !== address
    ) {
      throw new Error('Wrong EVM Gas Station signer')
    }
    return signed.signature.value
  } finally {
    if (!consumed) await evmSigner.cancel(key, prepared.commandId).catch(() => {})
  }
}

async function ensureZcashCredentialBound(
  walletId: string,
  binding: Awaited<ReturnType<typeof credentialSession.getCredentialBinding>>
): Promise<void> {
  const credentialState = await forwardKeyringRpcToOffscreen<'locked' | 'unlocked'>(
    'credential.getState',
    {
      walletId,
      keyDomainId: binding.keyDomainId,
      credentialGenerationId: binding.credentialGenerationId,
      globalUnlockEpoch: binding.globalUnlockEpoch
    }
  )
  if (credentialState === 'unlocked') return
  // Worker identity signing is bound to one software wallet at a time.
  if (!(await credentialSession.bindZcashCredential(walletId))) {
    throw new Error('Noir identity credential is unavailable')
  }
}

async function restoreActiveSoftwareZcashBinding(
  primaryWalletId: string,
  epoch: string
): Promise<void> {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  const active = snapshot?.manifest.activeAccount
  if (!snapshot || !active || active.keyDomainId === primaryWalletId) return
  const activeDomain = snapshot.keyDomains.find(item => item.id === active.keyDomainId)
  if (activeDomain?.source.kind !== 'software') return
  const binding = await credentialSession.getCredentialBinding(active.keyDomainId)
  if (binding.globalUnlockEpoch === epoch) {
    await credentialSession.bindZcashCredential(active.keyDomainId)
  }
}

export async function signGasStationIdentity(input: {
  readonly walletId: string
  readonly network: Network
  readonly globalUnlockEpoch: string
  readonly intent: NoirIdentityIntent
}): Promise<GasStationIdentityProof> {
  return serializeIdentity(async () => {
    const primary = await resolvePrimaryGasStationSigner(input.network)
    const binding = await credentialSession.getCredentialBinding(primary.keyDomainId)
    if (binding.globalUnlockEpoch !== input.globalUnlockEpoch) {
      throw new Error('Wallet session changed during Gas Station signing')
    }
    if (primary.signer.kind === 'zec') {
      try {
        await ensureZcashCredentialBound(primary.keyDomainId, binding)
        const proof = await forwardKeyringRpcToOffscreen<
          RPCSchema['noir-identity.sign']['response']
        >('noir-identity.sign', {
          walletId: primary.keyDomainId,
          network: input.network,
          globalUnlockEpoch: binding.globalUnlockEpoch,
          intent: input.intent
        })
        const latest = await resolvePrimaryGasStationSigner(input.network)
        if (
          latest.keyDomainId !== primary.keyDomainId ||
          latest.accountId !== primary.accountId ||
          (await credentialSession.getCredentialBinding(primary.keyDomainId)).globalUnlockEpoch !==
            binding.globalUnlockEpoch
        ) {
          throw new Error('Wallet session changed during Gas Station signing')
        }
        return { family: 'zec', address: proof.address, signature: proof.signature }
      } finally {
        await restoreActiveSoftwareZcashBinding(
          primary.keyDomainId,
          binding.globalUnlockEpoch
        ).catch(() => {})
      }
    }

    const signature = await signEvmGasStationMessage({
      keyDomainId: primary.keyDomainId,
      chainId: primary.signer.chainId,
      addressIndex: primary.signer.addressIndex,
      address: primary.signer.address,
      message: noirIdentityMessage(input.intent)
    })
    const latest = await resolvePrimaryGasStationSigner(input.network)
    if (
      latest.keyDomainId !== primary.keyDomainId ||
      latest.accountId !== primary.accountId ||
      (await credentialSession.getCredentialBinding(primary.keyDomainId)).globalUnlockEpoch !==
        binding.globalUnlockEpoch
    ) {
      throw new Error('Wallet session changed during Gas Station signing')
    }
    return { family: 'evm', address: primary.signer.address, signature }
  })
}

/** Sign an unbound Gas Station funding request with the account's primary wallet. */
export async function signGasStationGasRequest(input: {
  readonly network: Network
  readonly idempotency_key: string
  readonly chain: string
  readonly amount: string
  readonly recipient: string
}): Promise<{
  readonly time: number
  readonly signature: string
  readonly signer_family?: 'evm'
  readonly signer_address?: string
}> {
  const primary = await resolvePrimaryGasStationSigner(input.network)
  const binding = await credentialSession.getCredentialBinding(primary.keyDomainId)
  const time = Date.now()
  const proof = await signGasStationIdentity({
    walletId: primary.keyDomainId,
    network: input.network,
    globalUnlockEpoch: binding.globalUnlockEpoch,
    intent: {
      kind: 'gas',
      time,
      idempotency_key: input.idempotency_key,
      chain: input.chain,
      amount: input.amount,
      recipient: input.recipient
    }
  })
  return {
    time,
    signature: proof.signature,
    ...gasStationSignerFields(proof)
  }
}
