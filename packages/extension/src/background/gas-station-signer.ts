import { secp256k1 } from '@noble/curves/secp256k1'
import type { ChainId } from '@/core/chains/domain'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { noirIdentityMessage, type NoirIdentityIntent } from '@/core/worker/noir-identity-signing'
import { forwardKeyringRpcToOffscreen } from '@/core/worker/client'
import type { RPCSchema } from '@/core/worker/types'
import { nearTransferSigningWallet, readStoredNearImplicitAddress } from '@/core/chains/near'
import {
  parseNearAccessKeyChainId,
  readNearAccessKeyScope,
  sameNearChainPublicKey
} from '@/core/chains/near/access-keys'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import {
  createConfiguredNearRpcClient,
  nearChainAccessKeysFromList
} from '@/infrastructure/chains/near'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  NearMultichainSigningClient,
  readNearFullAccessKey,
  type NearStoredSigner
} from '@/infrastructure/keyring/multichain/near-signing-client'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { bytesToBase64 } from '@/lib/bytes'
import { GasStationBindingFailure } from '@/lib/gas-station-binding-failure'
import {
  isGasStationNearProof,
  isGasStationNearSignature,
  parseGasStationNearPublicKey
} from '@/lib/gas-station-near-proof'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { Network } from '@/types'
import { credentialSession } from './credential-session'
import {
  gasStationNearWalletKeys,
  gasStationSignerFields,
  resolveGasStationPrimaryAccountFromSnapshot,
  resolveGasStationSignerFromSnapshot,
  selectGasStationNearSigner,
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

const GAS_STATION_ONE_CLICK = Object.freeze({
  walletDomain: 'www.zknoir.com'
})

const repository = new IndexedDbStorageV2Repository()
const evmSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
const nearSigner = new NearMultichainSigningClient({
  credentials: credentialSession,
  resolveSigner: locateGasStationNearSigner,
  readAccessKey: readNearFullAccessKey((accountId, publicKey, signal) =>
    gasStationNearRpc().getAccessKey(accountId, publicKey, signal)
  )
})
const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession })
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/
const nearRpcClients = new Map<string, ReturnType<typeof createConfiguredNearRpcClient>>()
let identityOperation: Promise<void> = Promise.resolve()

function serializeIdentity<T>(work: () => Promise<T>): Promise<T> {
  const task = identityOperation.then(work, work)
  identityOperation = task.then(
    () => {},
    () => {}
  )
  return task
}

function gasStationNearNetwork(chainId: string): Network {
  if (chainId === 'near:mainnet') return 'mainnet'
  if (chainId === 'near:testnet') return 'testnet'
  throw new Error('NEAR Gas Station signing wallet is unavailable')
}

function gasStationNearRpc(
  chainId: string = resolveNearRuntimeNetworkConfig(DEFAULT_NETWORK).chainId
): ReturnType<typeof createConfiguredNearRpcClient> {
  const cached = nearRpcClients.get(chainId)
  if (cached) return cached
  const network = resolveNearRuntimeNetworkConfig(gasStationNearNetwork(chainId))
  const client = createConfiguredNearRpcClient({
    chainId: network.chainId,
    rpcUrl: network.rpcUrl
  })
  nearRpcClients.set(chainId, client)
  return client
}

async function listGasStationNearChainKeys(chainId: string, address: string) {
  const rpc = gasStationNearRpc(chainId)
  await rpc.assertExpectedChain()
  return nearChainAccessKeysFromList(await rpc.listAccessKeys(address))
}

async function assertGasStationNearFullAccessKey(
  chainId: string,
  address: string,
  publicKey: string
): Promise<void> {
  const chainKeys = await listGasStationNearChainKeys(chainId, address)
  const matched = chainKeys.find(
    key => key.permission === 'full-access' && sameNearChainPublicKey(key.publicKey, publicKey)
  )
  if (!matched) {
    throw new GasStationBindingFailure(
      'near-key-unavailable',
      'NEAR Gas Station requires a FullAccess key'
    )
  }
}

async function locateGasStationNearSigner(input: {
  readonly keyDomainId: string
  readonly chainId: string
  readonly accountIndex: number
  readonly accountId?: string
}): Promise<NearStoredSigner | null> {
  if (input.chainId !== 'near:mainnet' && input.chainId !== 'near:testnet') {
    throw new Error('NEAR Gas Station signing wallet is unavailable')
  }
  const snapshot = await readActiveStorageV2Snapshot(repository)
  if (!snapshot) throw new Error('NEAR Gas Station signing wallet is unavailable')
  const accounts = snapshot.accounts.filter(
    account =>
      account.keyDomainId === input.keyDomainId && account.accountIndex === input.accountIndex
  )
  if (accounts.length === 0) throw new Error('NEAR Gas Station signing wallet is unavailable')
  if (accounts.length !== 1) throw new Error('NEAR signing account is ambiguous')
  const account = accounts[0]
  const chainAccounts = snapshot.chainAccounts.filter(
    candidate =>
      candidate.scope.keyDomainId === input.keyDomainId &&
      candidate.scope.accountId === account.id &&
      candidate.scope.chainId === input.chainId
  )
  if (chainAccounts.length === 0) throw new Error('NEAR Gas Station signing wallet is unavailable')
  if (chainAccounts.length !== 1) throw new Error('NEAR signing account is ambiguous')
  const chainAccount = chainAccounts[0]
  if (chainAccount.identity.kind !== 'account-identifier') {
    throw new Error('NEAR Gas Station signing wallet is unavailable')
  }
  const keyDomain = snapshot.keyDomains.find(candidate => candidate.id === input.keyDomainId)
  if (!keyDomain) throw new Error('NEAR signing wallet is missing')
  const source = keyDomain.source
  if (source.kind !== 'software' && source.kind !== 'hardware' && source.kind !== 'private-key') {
    throw new Error('NEAR Gas Station signing wallet is unavailable')
  }
  const address = (input.accountId ?? chainAccount.identity.value).toLowerCase()
  const wallet = nearTransferSigningWallet({
    walletKind: source.kind,
    nearKeyType: source.kind === 'private-key' ? source.nearKeyType : undefined,
    implicitAddress: readStoredNearImplicitAddress(
      snapshot.addresses,
      chainAccount.id,
      chainAccount.identity.value
    )
  })
  const scope = await readNearAccessKeyScope(
    keyDomain.id,
    account.id,
    parseNearAccessKeyChainId(input.chainId)
  )
  const selected = selectGasStationNearSigner({
    chainKeys: await listGasStationNearChainKeys(input.chainId, address),
    walletKeys: gasStationNearWalletKeys({
      records: scope.records,
      walletEd25519PublicKey: wallet?.ed25519PublicKey
    }),
    primaryPublicKey: scope.primaryPublicKey
  })
  return {
    resolved: {
      scheme: selected.scheme,
      signer: selected.signer,
      publicKey: selected.publicKey
    },
    walletKind: source.kind,
    accountId: account.id,
    credentialRef: keyDomain.credentialRef
  }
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
    throw new GasStationBindingFailure(
      'account-changed',
      'Active account changed during Gas Station signing'
    )
  }
  const primary = resolveGasStationPrimaryAccountFromSnapshot(snapshot, network)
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
    throw new GasStationBindingFailure(
      'account-changed',
      'Active account changed during Gas Station signing'
    )
  }
  return resolveGasStationSignerFromSnapshot(snapshot, keyDomainId, active.accountId, network)
}

export async function resolveGasStationWalletSigner(
  keyDomainId: string,
  accountId: string,
  network: Network,
  storage: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'> = repository
): Promise<{
  readonly keyDomainId: string
  readonly accountId: string
  readonly signer: GasStationSigner
}> {
  const snapshot = await readActiveStorageV2Snapshot(storage)
  if (!snapshot?.manifest.activeAccount) {
    throw new GasStationBindingFailure(
      'account-changed',
      'Active account changed during Gas Station signing'
    )
  }
  return {
    keyDomainId,
    accountId,
    signer: resolveGasStationSignerFromSnapshot(snapshot, keyDomainId, accountId, network)
  }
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

export async function signSolanaGasStationMessage(input: {
  readonly keyDomainId: string
  readonly chainId: ChainId
  readonly accountIndex: number
  readonly address: string
  readonly message: string
}): Promise<string> {
  const key = parseKeyDomainId(input.keyDomainId)
  const prepared = await solanaSigner.prepare(key, {
    kind: 'solana-message',
    chainId: input.chainId,
    accountIndex: input.accountIndex,
    message: new TextEncoder().encode(input.message)
  })
  let consumed = false
  try {
    if (
      prepared.execution.kind !== 'internal' ||
      prepared.summary.schema !== 'solana.message.v1' ||
      prepared.summary.fields.signer !== input.address ||
      prepared.summary.review.level === 'blocked' ||
      prepared.expiresAt <= Date.now()
    ) {
      throw new Error('Solana Gas Station signature unavailable')
    }
    const signed = await solanaSigner.confirm(key, prepared.commandId)
    consumed = true
    if (
      signed.kind !== 'signature' ||
      signed.signature.encoding !== 'utf8' ||
      signed.address !== input.address ||
      !SOLANA_SIGNATURE.test(signed.signature.value)
    ) {
      throw new Error('Wrong Solana Gas Station signer')
    }
    return signed.signature.value
  } finally {
    if (!consumed) await solanaSigner.cancel(key, prepared.commandId).catch(() => {})
  }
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
  if (input.privateExecution) {
    const pea = await nearSigner.deriveNearPea(key, input.accountIndex)
    if (pea.address.toLowerCase() !== address) {
      throw new Error('NEAR Gas Station signature unavailable')
    }
    await assertGasStationNearFullAccessKey(input.chainId, address, pea.publicKey)
  }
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
    const preparedPublicKey = parseGasStationNearPublicKey(fields.publicKey)
    if (
      prepared.execution.kind !== 'internal' ||
      prepared.summary.schema !== 'near.nep413-message.v1' ||
      String(fields.signerId ?? '').toLowerCase() !== address ||
      fields.recipient !== GAS_STATION_ONE_CLICK.walletDomain ||
      fields.nonceBase64 !== nonce ||
      !preparedPublicKey ||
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
      signed.publicKey !== preparedPublicKey ||
      !isGasStationNearSignature(signed.signature.value, signed.publicKey)
    ) {
      throw new Error('Wrong NEAR Gas Station signer')
    }
    await assertGasStationNearFullAccessKey(input.chainId, address, signed.publicKey)
    if (!isGasStationNearProof(signed.publicKey, nonce, signed.signature.value)) {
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

async function assertWalletSignerUnchanged(
  wallet: {
    readonly keyDomainId: string
    readonly accountId: string
  },
  network: Network,
  unlockEpoch: string
): Promise<void> {
  const latest = await resolveGasStationWalletSigner(wallet.keyDomainId, wallet.accountId, network)
  if (
    latest.keyDomainId !== wallet.keyDomainId ||
    latest.accountId !== wallet.accountId ||
    (await credentialSession.getCredentialBinding(wallet.keyDomainId)).globalUnlockEpoch !==
      unlockEpoch
  ) {
    throw new GasStationBindingFailure(
      'account-changed',
      'Wallet session changed during Gas Station signing'
    )
  }
}

async function signResolvedGasStationIdentity(
  wallet: {
    readonly keyDomainId: string
    readonly accountId: string
    readonly signer: GasStationSigner
  },
  input: {
    readonly network: Network
    readonly globalUnlockEpoch: string
    readonly intent: NoirIdentityIntent
  }
): Promise<GasStationIdentityProof> {
  const binding = await credentialSession.getCredentialBinding(wallet.keyDomainId)
  if (binding.globalUnlockEpoch !== input.globalUnlockEpoch) {
    throw new GasStationBindingFailure(
      'account-changed',
      'Wallet session changed during Gas Station signing'
    )
  }
  if (wallet.signer.kind === 'zec') {
    try {
      await ensureZcashCredentialBound(wallet.keyDomainId, binding)
      const proof = await forwardKeyringRpcToOffscreen<RPCSchema['noir-identity.sign']['response']>(
        'noir-identity.sign',
        {
          walletId: wallet.keyDomainId,
          network: input.network,
          globalUnlockEpoch: binding.globalUnlockEpoch,
          intent: input.intent
        }
      )
      await assertWalletSignerUnchanged(wallet, input.network, binding.globalUnlockEpoch)
      return { family: 'zec', address: proof.address, signature: proof.signature }
    } finally {
      await restoreActiveSoftwareZcashBinding(wallet.keyDomainId, binding.globalUnlockEpoch).catch(
        () => {}
      )
    }
  }

  if (wallet.signer.kind === 'near') {
    const signed = await signNearGasStationMessage({
      keyDomainId: wallet.keyDomainId,
      chainId: wallet.signer.chainId,
      accountIndex: wallet.signer.accountIndex,
      address: wallet.signer.address,
      message: noirIdentityMessage(input.intent)
    })
    await assertWalletSignerUnchanged(wallet, input.network, binding.globalUnlockEpoch)
    return {
      family: 'near',
      address: wallet.signer.address,
      signature: signed.signature,
      public_key: signed.public_key,
      nonce: signed.nonce
    }
  }

  if (wallet.signer.kind === 'solana') {
    const signature = await signSolanaGasStationMessage({
      keyDomainId: wallet.keyDomainId,
      chainId: wallet.signer.chainId,
      accountIndex: wallet.signer.accountIndex,
      address: wallet.signer.address,
      message: noirIdentityMessage(input.intent)
    })
    await assertWalletSignerUnchanged(wallet, input.network, binding.globalUnlockEpoch)
    return { family: 'solana', address: wallet.signer.address, signature }
  }

  const signature = await signEvmGasStationMessage({
    keyDomainId: wallet.keyDomainId,
    chainId: wallet.signer.chainId,
    addressIndex: wallet.signer.addressIndex,
    address: wallet.signer.address,
    message: noirIdentityMessage(input.intent)
  })
  await assertWalletSignerUnchanged(wallet, input.network, binding.globalUnlockEpoch)
  return { family: 'evm', address: wallet.signer.address, signature }
}

export async function signGasStationIdentity(input: {
  readonly walletId: string
  readonly network: Network
  readonly globalUnlockEpoch: string
  readonly intent: NoirIdentityIntent
}): Promise<GasStationIdentityProof> {
  return serializeIdentity(async () => {
    const primary = await resolvePrimaryGasStationSigner(input.network)
    return signResolvedGasStationIdentity(primary, input)
  })
}

/** Sign as a specific wallet. Merge sources keep their own identity; the target stays the main wallet. */
export async function signGasStationWalletIdentity(input: {
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
  readonly globalUnlockEpoch: string
  readonly intent: NoirIdentityIntent
}): Promise<GasStationIdentityProof> {
  return serializeIdentity(async () => {
    const wallet = await resolveGasStationWalletSigner(
      input.walletId,
      input.accountId,
      input.network
    )
    return signResolvedGasStationIdentity(wallet, input)
  })
}

export async function resolveGasStationWalletAddress(input: {
  readonly walletId: string
  readonly accountId: string
  readonly network: Network
}): Promise<{ readonly family: 'zec' | 'evm' | 'near' | 'solana'; readonly address: string }> {
  const wallet = await resolveGasStationWalletSigner(input.walletId, input.accountId, input.network)
  if (wallet.signer.kind === 'zec') {
    const binding = await credentialSession.getCredentialBinding(wallet.keyDomainId)
    await ensureZcashCredentialBound(wallet.keyDomainId, binding)
    try {
      // Worker getPublicKey returns the current receive key unless addressIndex is 0.
      // Gas Station ZEC identity and noir-identity.sign always use the index-0 key.
      const identity = await credentialSession.getZcashPublicKey(
        wallet.keyDomainId,
        input.network,
        0,
        0
      )
      const address = secp256k1.ProjectivePoint.fromHex(identity.pubkey).toHex(true).toLowerCase()
      if (!/^[0-9a-f]{66}$/.test(address)) {
        throw new Error('ZEC Gas Station address unavailable')
      }
      return { family: 'zec', address }
    } finally {
      await restoreActiveSoftwareZcashBinding(wallet.keyDomainId, binding.globalUnlockEpoch).catch(
        () => {}
      )
    }
  }
  return { family: wallet.signer.kind, address: wallet.signer.address }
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
  readonly signer_family?: 'zec' | 'evm' | 'near' | 'solana'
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
