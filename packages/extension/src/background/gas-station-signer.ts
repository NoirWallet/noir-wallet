import { secp256k1 } from '@noble/curves/secp256k1'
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
  resolveGasStationSignerFromSnapshot,
  type GasStationIdentityProof,
  type GasStationSigner
} from './gas-station-signer-model'

export {
  gasStationSignerFields,
  resolveGasStationSignerFromSnapshot,
  supportsGasStationSigning,
  type GasStationIdentityProof,
  type GasStationSigner
} from './gas-station-signer-model'

const repository = new IndexedDbStorageV2Repository()
const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })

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

/** Index-0 compressed ZEC pubkey used as the Gas Station bind identity. */
export async function resolveActiveGasStationZecAddress(
  keyDomainId: string,
  network: Network
): Promise<string> {
  const signer = await resolveActiveGasStationSigner(keyDomainId, network)
  if (signer.kind !== 'zec') throw new Error('ZEC Gas Station address unavailable')
  const binding = await credentialSession.getCredentialBinding(keyDomainId)
  await ensureZcashCredentialBound(keyDomainId, binding)
  const identity = await credentialSession.getZcashPublicKey(keyDomainId, network, 0, 0)
  const address = secp256k1.ProjectivePoint.fromHex(identity.pubkey).toHex(true).toLowerCase()
  if (!/^[0-9a-f]{66}$/.test(address)) throw new Error('ZEC Gas Station address unavailable')
  return address
}

export async function signGasStationIdentity(input: {
  readonly walletId: string
  readonly network: Network
  readonly globalUnlockEpoch: string
  readonly intent: NoirIdentityIntent
}): Promise<GasStationIdentityProof> {
  const signer = await resolveActiveGasStationSigner(input.walletId, input.network)
  if (signer.kind === 'zec') {
    const binding = await credentialSession.getCredentialBinding(input.walletId)
    await ensureZcashCredentialBound(input.walletId, binding)
    const proof = await forwardKeyringRpcToOffscreen<RPCSchema['noir-identity.sign']['response']>(
      'noir-identity.sign',
      {
        walletId: input.walletId,
        network: input.network,
        globalUnlockEpoch: input.globalUnlockEpoch,
        intent: input.intent
      }
    )
    return { family: 'zec', address: proof.address, signature: proof.signature }
  }

  const signature = await signEvmGasStationMessage({
    keyDomainId: input.walletId,
    chainId: signer.chainId,
    addressIndex: signer.addressIndex,
    address: signer.address,
    message: noirIdentityMessage(input.intent)
  })
  return { family: 'evm', address: signer.address, signature }
}
