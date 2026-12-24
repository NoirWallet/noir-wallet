import type { ChainId } from '@/core/chains/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { noirIdentityMessage, type NoirIdentityIntent } from '@/core/worker/noir-identity-signing'
import { forwardKeyringRpcToOffscreen } from '@/core/worker/client'
import type { RPCSchema } from '@/core/worker/types'
import { GAS_STATION_ONE_CLICK } from '@/config/gas-station'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { NearMultichainSigningClient } from '@/infrastructure/keyring/multichain/near-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { bytesToBase64 } from '@/lib/bytes'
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
const nearSigner = new NearMultichainSigningClient({ credentials: credentialSession })
const NEAR_FULL_ACCESS_PUBLIC_KEY = /^ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}$/
const NEAR_SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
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

export async function deriveNearGasStationPrivateAddress(
  keyDomainId: string,
  accountIndex: number
): Promise<string> {
  const pea = await nearSigner.deriveNearPea(parseKeyDomainId(keyDomainId), accountIndex)
  return pea.address.toLowerCase()
}

function createNearGasStationNonce(): { readonly bytes: Uint8Array; readonly nonce: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return { bytes, nonce: bytesToBase64(bytes) }
}

export async function signNearGasStationMessage(input: {
  readonly keyDomainId: string
  readonly chainId: ChainId
  readonly accountIndex: number
  readonly address: string
  readonly message: string
  readonly privateExecution?: boolean
}): Promise<{
  readonly signature: string
  readonly public_key: string
  readonly nonce: string
}> {
  const key = parseKeyDomainId(input.keyDomainId)
  const address = input.address.toLowerCase()
  const { bytes, nonce } = createNearGasStationNonce()
  const prepared = await nearSigner.prepare(key, {
    kind: input.privateExecution ? 'pea-near-message' : 'near-nep413-message',
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    request: {
      chainId: input.chainId,
      accountIndex: input.accountIndex,
      accountId: address,
      message: input.message,
      recipient: GAS_STATION_ONE_CLICK.walletDomain,
      nonce: Array.from(bytes),
      state: null,
      callbackUrl: null
    }
  })
  let consumed = false
  try {
    const fields = prepared.summary.fields as Readonly<Record<string, unknown>>
    const message = fields.message as { encoding?: string; value?: string } | undefined
    if (
      prepared.execution.kind !== 'internal' ||
      prepared.summary.schema !== 'near.nep413-message.v1' ||
      String(fields.signerId ?? '').toLowerCase() !== address ||
      fields.recipient !== GAS_STATION_ONE_CLICK.walletDomain ||
      fields.nonceBase64 !== nonce ||
      typeof fields.publicKey !== 'string' ||
      !NEAR_FULL_ACCESS_PUBLIC_KEY.test(fields.publicKey) ||
      message?.encoding !== 'utf8' ||
      message.value !== input.message ||
      prepared.summary.review.level === 'blocked' ||
      prepared.expiresAt <= Date.now()
    ) {
      throw new Error('NEAR Gas Station signature unavailable')
    }
    const signed = await nearSigner.confirm(key, prepared.commandId)
    consumed = true
    if (
      signed.kind !== 'signature' ||
      signed.signature.encoding !== 'base64' ||
      signed.address?.toLowerCase() !== address ||
      typeof signed.publicKey !== 'string' ||
      !NEAR_FULL_ACCESS_PUBLIC_KEY.test(signed.publicKey) ||
      !NEAR_SIGNATURE.test(signed.signature.value)
    ) {
      throw new Error('Wrong NEAR Gas Station signer')
    }
    return {
      signature: signed.signature.value,
      public_key: signed.publicKey,
      nonce
    }
  } finally {
    if (!consumed) await nearSigner.cancel(key, prepared.commandId).catch(() => {})
  }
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

    if (primary.signer.kind === 'near') {
      const signed = await signNearGasStationMessage({
        keyDomainId: primary.keyDomainId,
        chainId: primary.signer.chainId,
        accountIndex: primary.signer.accountIndex,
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
      return {
        family: 'near',
        address: primary.signer.address,
        signature: signed.signature,
        public_key: signed.public_key,
        nonce: signed.nonce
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
  readonly signer_family?: 'zec' | 'evm' | 'near'
  readonly signer_address?: string
  readonly public_key?: string
  readonly nonce?: string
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
