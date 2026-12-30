import { deviceOperations } from '@/core/keyring/domain/hardware-capabilities'
/**
 * Extension-page messages for NEAR access-key management.
 * Draft creation encrypts the new vault with the unlocked session password.
 * The page receives the 24 words only after that save. Add still checks the
 * password the user types.
 */
import { parseChainId } from '@/core/chains/registry'
import {
  nearTransferSigningWallet,
  readStoredNearImplicitAddress
} from '@/core/chains/near/transfer-signer'
import {
  createNearAccessKeyStore,
  resolveNearSigner,
  type NearAccessKeyChainId,
  type NearAccessKeyRecord,
  type NearAccessKeyStoragePort,
  type NearChainAccessKey
} from '@/core/chains/near/access-keys'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { KeyringError } from '@/core/keyring/protocol/errors'
import type { SigningResult } from '@/core/keyring/ports'
import { NEAR_CHAIN_FEATURE_FLAG } from '@/config/multichain-feature-flags'
import { readEnabledChainFeatureFlags } from '@/config/enabled-chain-feature-flags'
import { getNearNetworkConfig } from '@/config/networks'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import {
  resolveNearBlocksMlDsaPublicKey,
  nearBlocksApiOrigin,
  type NearMlDsaPublicKeyLookup
} from '@/core/chains/near/access-keys/nearblocks-public-key'
import { parseNearBlocksAccountKeyBlocks } from '@/core/chains/near/access-keys/nearblocks-account-keys'
import { request } from '@/lib/fetch'
import { logNearAccessKeyFailure, nearAccessKeyErrorName } from '@/lib/near-access-key-log'
import { createConfiguredNearRpcClient } from '@/infrastructure/chains/near'
import {
  estimateNearAccessKeyFee,
  nearChainAccessKeysFromList,
  NearAccessKeyExecutor,
  type NearAccessKeyRpc,
  type NearAccessKeySigner as NearAccessKeyExecutionSigner
} from '@/infrastructure/chains/near/access-keys'
import { NearRpcError } from '@/infrastructure/chains/near/near-rpc-types'
import { credentialLifecycle } from '@/background/credential-lifecycle'
import { backgroundZcashWalletRuntime } from '@/background/zcash-wallet-runtime'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import {
  indexedDbNearAttachedKeySlotStore,
  openNearAttachedKeyVault,
  type NearAttachedKeySlotRecord
} from '@/infrastructure/keyring/near-attached-keys'
import { BackgroundMultichainTransport } from '@/infrastructure/keyring/multichain/background-transport'
import { MultichainCommandClient } from '@/infrastructure/keyring/multichain/command-client'
import {
  NearMultichainSigningClient,
  readNearFullAccessKey,
  type NearAttachedKeySlotRequest,
  type NearStoredSigner
} from '@/infrastructure/keyring/multichain/near-signing-client'
import {
  parseRawEncryptedVault,
  parseRawExportedPrivateKey,
  parseRawNearMlDsaAccessKey,
  type RawEncryptedVault
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import {
  isTrustedRuntimeMessageSender,
  type RuntimeMessageSenderLike
} from '@/lib/runtime-message-security'
import {
  DEFAULT_NETWORK,
  initializeRuntimeNetwork,
  isRuntimeNetworkInitialized
} from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'

import { credentialSession } from '../credential-session'
import { createNearAccessKeyDraftStore } from './near-access-key-drafts'
import { createNearAccessKeyOpStore } from './near-access-key-ops'
import {
  createNearAccessKeyService,
  NearAccessKeyRequestError,
  type NearAccessKeyAccountContext,
  type NearAccessKeyChainRead,
  type NearAccessKeyDirectory,
  type NearAccessKeyService
} from './near-access-key-service'

const MESSAGE_TYPES = Object.freeze([
  'NEAR_ACCESS_KEYS_LIST',
  'NEAR_ACCESS_KEY_DRAFT_CREATE',
  'NEAR_ACCESS_KEY_DRAFT_DISCARD',
  'NEAR_ACCESS_KEY_ADD',
  'NEAR_ACCESS_KEY_IMPORT',
  'NEAR_ACCESS_KEY_VERIFY_PASSWORD',
  'NEAR_ACCESS_KEY_IMPORT_HARDWARE',
  'NEAR_ACCESS_KEY_ADD_HARDWARE',
  'NEAR_ACCESS_KEY_EXPORT',
  'NEAR_ACCESS_KEY_EXPORT_PHRASE',
  'NEAR_ACCESS_KEY_WALLET_PHRASE',
  'NEAR_ACCESS_KEY_SET_PRIMARY',
  'NEAR_ACCESS_KEY_REVOKE',
  'NEAR_ACCESS_KEY_OP_STATUS'
])

let runtimePromise: Promise<NearAccessKeyService> | null = null

export function isNearAccessKeyRuntimeMessage(message: { readonly type?: unknown }): boolean {
  return typeof message.type === 'string' && MESSAGE_TYPES.includes(message.type)
}

export function handleNearAccessKeyMessage(
  message: Readonly<Record<string, unknown>>,
  sender: RuntimeMessageSenderLike
): Promise<{ readonly result: unknown } | { readonly error: string }> {
  if (!extensionPage(message.type, sender)) return Promise.resolve({ error: 'unauthorized' })
  return runtime()
    .then(service => dispatch(service, message))
    .then(result => ({ result }))
    .catch(error => {
      console.warn('handleNearAccessKeyMessage error: %o', error)
      const stage = nearAccessKeyMessageStage(message.type)
      if (error instanceof NearAccessKeyRequestError) {
        logNearAccessKeyFailure(stage, error.code)
        return { error: error.code }
      }
      logNearAccessKeyFailure(stage, nearAccessKeyErrorName(error))
      return { error: 'internal' }
    })
}

export function cancelNearAccessKeyWork(): void {
  if (!runtimePromise) return
  void runtimePromise.then(service => service.cancel()).catch(() => undefined)
}

export function resumeNearAccessKeyWork(): Promise<void> {
  return runtime()
    .then(service => service.resume())
    .catch(() => undefined)
}

function nearAccessKeyMessageStage(type: unknown): string {
  return typeof type === 'string' && (MESSAGE_TYPES as readonly string[]).includes(type)
    ? type
    : 'message'
}

function runtime(): Promise<NearAccessKeyService> {
  runtimePromise ??= Promise.resolve(createNearAccessKeyService(productionDeps()))
  return runtimePromise
}

async function dispatch(
  service: NearAccessKeyService,
  message: Readonly<Record<string, unknown>>
): Promise<unknown> {
  const scope = readScope(message)
  if (!scope) throw new NearAccessKeyRequestError('invalid-message')
  switch (message.type) {
    case 'NEAR_ACCESS_KEYS_LIST':
      return service.list(scope)
    case 'NEAR_ACCESS_KEY_DRAFT_CREATE':
      return service.createDraft({ ...scope, scheme: readScheme(message.scheme) })
    case 'NEAR_ACCESS_KEY_DRAFT_DISCARD':
      return service.discardDraft({ ...scope, draftId: readId(message.draftId) })
    case 'NEAR_ACCESS_KEY_ADD':
      return service.add({
        ...scope,
        password: readPassword(message.password),
        source: readSource(message.source),
        ...(message.draftId === undefined ? {} : { draftId: readId(message.draftId) }),
        ...(message.answers === undefined ? {} : { answers: readAnswers(message.answers) }),
        ...(message.confirmIndexes === undefined
          ? {}
          : { confirmIndexes: readConfirmIndexes(message.confirmIndexes) })
      })
    case 'NEAR_ACCESS_KEY_IMPORT':
      return service.importKey({
        ...scope,
        privateKey: readPassword(message.privateKey),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_VERIFY_PASSWORD':
      return service.verifyPassword({
        ...scope,
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_IMPORT_HARDWARE':
      return service.importHardware({
        ...scope,
        publicKey: readId(message.publicKey),
        derivationPath: readId(message.derivationPath),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_ADD_HARDWARE':
      return service.addHardware({
        ...scope,
        publicKey: readId(message.publicKey),
        derivationPath: readId(message.derivationPath),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_EXPORT':
      return service.exportKey({
        ...scope,
        publicKey: readId(message.publicKey),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_EXPORT_PHRASE':
      return service.exportPhrase({
        ...scope,
        publicKey: readId(message.publicKey),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_WALLET_PHRASE':
      return service.previewWalletPhrase(scope)
    case 'NEAR_ACCESS_KEY_SET_PRIMARY':
      return service.setPrimary({
        ...scope,
        publicKey: readId(message.publicKey),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_REVOKE':
      return service.revoke({
        ...scope,
        publicKey: readId(message.publicKey),
        password: readPassword(message.password)
      })
    case 'NEAR_ACCESS_KEY_OP_STATUS':
      return service.opStatus({ ...scope, opId: readId(message.opId) })
    default:
      throw new NearAccessKeyRequestError('invalid-message')
  }
}

function productionDeps() {
  const repository = new IndexedDbStorageV2Repository()
  const credentials = new IndexedDbCredentialRepository()
  const keys = createNearAccessKeyStore(chromeAccessKeyStorage())
  const directory = createDirectory(repository, credentials)
  return {
    keys,
    ops: createNearAccessKeyOpStore(chromeAccessKeyStorage()),
    drafts: createNearAccessKeyDraftStore(),
    slots: indexedDbNearAttachedKeySlotStore,
    directory,
    chain: createChain(directory, keys),
    crypto: createCrypto(),
    resolveMlDsaPublicKey: (input: NearMlDsaPublicKeyLookup) =>
      resolveNearBlocksMlDsaPublicKey(input, url =>
        request(url, { timeoutMs: 15_000, maxBytes: 256 * 1024 })
      ),
    readAccountKeyBlocks
  }
}

const ACCOUNT_KEY_PAGE_BYTES = 1024 * 1024
const ACCOUNT_KEY_PAGE_TIMEOUT_MS = 8_000

async function readAccountKeyBlocks(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly accountId: string
}): Promise<Readonly<Record<string, number>>> {
  const blocks: Record<string, number> = {}
  try {
    const origin = nearBlocksApiOrigin(input.network)
    let url: string | null = `${origin}/v3/accounts/${encodeURIComponent(input.accountId)}/keys`
    const seen = new Set<string>()
    for (let page = 0; page < 5 && url; page += 1) {
      if (seen.has(url)) break
      seen.add(url)
      let payload: unknown
      try {
        payload = await request(url, {
          timeoutMs: ACCOUNT_KEY_PAGE_TIMEOUT_MS,
          maxBytes: ACCOUNT_KEY_PAGE_BYTES
        })
      } catch {
        break
      }
      const parsed = parseNearBlocksAccountKeyBlocks(payload)
      for (const [publicKey, height] of Object.entries(parsed)) {
        const current = blocks[publicKey]
        if (current === undefined || height > current) blocks[publicKey] = height
      }
      if (page === 4) break
      url = nextAccountKeysUrl(payload, url, origin)
    }
  } catch {
    return {}
  }
  return blocks
}

function nextAccountKeysUrl(payload: unknown, current: string, origin: string): string | null {
  if (!isRecord(payload)) return null
  const link = nextLink(payload)
  if (link) {
    let next: URL
    try {
      next = new URL(link, current)
    } catch {
      return cursorUrl(payload, current)
    }
    if (next.origin !== origin || next.href === current) return null
    return next.href
  }
  return cursorUrl(payload, current)
}

function nextLink(value: Readonly<Record<string, unknown>>): string | null {
  const links = isRecord(value.links) ? value.links : null
  const candidates = [links?.next, value.next, value.next_page, value.link]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('/')
    ) {
      return trimmed
    }
  }
  return null
}

function cursorUrl(value: Readonly<Record<string, unknown>>, current: string): string | null {
  const meta = isRecord(value.meta) ? value.meta : null
  const candidates = [value.cursor, value.next_cursor, meta?.cursor, meta?.next_cursor]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const cursor = candidate.trim()
    if (cursor.length === 0 || cursor.length > 2048) continue
    if (cursor.includes('://') || cursor.startsWith('/') || /[\r\n]/.test(cursor)) continue
    let next: URL
    try {
      next = new URL(current)
    } catch {
      return null
    }
    next.searchParams.set('cursor', cursor)
    if (next.href === current) return null
    return next.href
  }
  return null
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createDirectory(
  repository: IndexedDbStorageV2Repository,
  credentials: IndexedDbCredentialRepository
): NearAccessKeyDirectory {
  return {
    async currentNetwork() {
      if (!isRuntimeNetworkInitialized()) await initializeRuntimeNetwork()
      return DEFAULT_NETWORK
    },
    async lookup(input) {
      const network = await this.currentNetwork()
      const chainId = getNearNetworkConfig(network).chainId
      if (!readEnabledChainFeatureFlags().includes(NEAR_CHAIN_FEATURE_FLAG)) {
        return { status: 'near-disabled' }
      }
      const snapshot = await readActiveStorageV2Snapshot(repository)
      const account = snapshot?.accounts.find(
        item => item.keyDomainId === input.walletId && item.id === input.accountId
      )
      const keyDomain = snapshot?.keyDomains.find(item => item.id === input.walletId)
      if (!snapshot || !account || !keyDomain) return { status: 'missing' }
      const chainAccounts = snapshot.chainAccounts.filter(
        item =>
          item.scope.keyDomainId === input.walletId &&
          item.scope.accountId === input.accountId &&
          item.scope.chainId === chainId
      )
      if (chainAccounts.length !== 1) return { status: 'near-disabled' }
      const chainAccount = chainAccounts[0]
      if (!chainAccount) return { status: 'near-disabled' }
      const storedAccount = useWalletStore.getState().getAccount(input.walletId, input.accountId)
      if (
        useWalletStore.getState().wallets.length > 0 &&
        storedAccount &&
        !isAccountChainEnabled(storedAccount, network, 'near', chainId)
      ) {
        return { status: 'near-disabled' }
      }
      const walletKind = classifyWallet(keyDomain.source, chainAccount.derivation.scheme)
      if (!walletKind) return { status: 'near-disabled' }
      const nearAccountId =
        chainAccount.identity.kind === 'account-identifier'
          ? chainAccount.identity.value
          : readStoredNearImplicitAddress(snapshot.addresses, chainAccount.id, '')
      if (!nearAccountId) return { status: 'near-disabled' }
      const credentialSet = await credentials.getCredentialSet(keyDomain.credentialRef)
      const context: NearAccessKeyAccountContext = {
        network,
        chainId,
        walletId: input.walletId,
        accountId: input.accountId,
        keyDomainId: input.walletId,
        credentialGenerationId: credentialSet?.manifest.credentialGenerationId ?? '',
        accountIndex: account.accountIndex,
        nearAccountId,
        walletKind,
        management:
          walletKind === 'hardware' ? 'hardware' : walletKind === 'pea' ? 'pea' : 'software',
        signer: await readSigner(
          input.walletId,
          input.accountId,
          chainId,
          keyDomain.source,
          snapshot.addresses,
          chainAccount.id,
          chainAccount.identity.kind === 'account-identifier' ? chainAccount.identity.value : ''
        )
      }
      return { status: 'ready', account: context }
    }
  }
}

function createChain(
  directory: NearAccessKeyDirectory,
  keys: ReturnType<typeof createNearAccessKeyStore>
) {
  let current: { readonly chainId: string; readonly rpc: NearAccessKeyRpc } | null = null
  async function rpc(): Promise<NearAccessKeyRpc> {
    const network = await directory.currentNetwork()
    const config = getNearNetworkConfig(network)
    if (!current || current.chainId !== config.chainId) {
      current = {
        chainId: config.chainId,
        rpc: createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
      }
    }
    return current.rpc
  }
  return {
    async readAccount(input: {
      readonly nearAccountId: string
      readonly signingPublicKey: string | null
      readonly signal?: AbortSignal
    }): Promise<NearAccessKeyChainRead> {
      const client = await rpc()
      const keysOnChain = await readChainKeys(client, input.nearAccountId, input.signal)
      if (keysOnChain === 'missing') return { status: 'missing', keys: [] }
      if (keysOnChain === 'unavailable') return { status: 'unavailable' }
      if (!input.signingPublicKey) {
        return { status: 'ready', accountOnChain: true, balanceCoversAdd: false, keys: keysOnChain }
      }
      const fee = await estimateNearAccessKeyFee({
        rpc: client,
        nearAccountId: input.nearAccountId,
        operation: 'add',
        signingPublicKey: input.signingPublicKey,
        signal: input.signal
      })
      if (fee.status === 'unavailable' && fee.code === 'rpc-failed')
        return { status: 'unavailable' }
      return {
        status: 'ready',
        accountOnChain: true,
        balanceCoversAdd: fee.status === 'quoted' && fee.balanceCoversRequired,
        keys: keysOnChain
      }
    },
    async readKeys(input: {
      readonly nearAccountId: string
      readonly signal?: AbortSignal
    }): Promise<NearAccessKeyChainRead> {
      const listed = await readChainKeys(await rpc(), input.nearAccountId, input.signal)
      if (listed === 'missing') return { status: 'missing', keys: [] }
      if (listed === 'unavailable') return { status: 'unavailable' }
      return { status: 'ready', keys: listed }
    },
    async execute(input: Parameters<NearAccessKeyExecutor['execute']>[0], signal: AbortSignal) {
      const client = await rpc()
      try {
        const result = await new NearAccessKeyExecutor({
          rpc: client,
          signer: executionSigner(client, keys),
          verifier: { verifyNearMessage }
        }).execute(input, signal)
        if (result.status === 'confirmed') return { status: 'confirmed' as const }
        return { status: 'failed' as const, code: result.code }
      } catch {
        return { status: 'failed' as const, code: 'rpc-failed' as const }
      }
    }
  }
}

function createCrypto() {
  return {
    async verifyPassword(input: { readonly password: string }) {
      try {
        const sessionPassword = await credentialSession.getProvisioningPassword()
        return passwordsMatch(sessionPassword, input.password)
          ? ('ok' as const)
          : ('incorrect-password' as const)
      } catch {
        return 'locked' as const
      }
    },
    readSessionPassword() {
      return credentialSession.getProvisioningPassword()
    },
    async readWalletMnemonic(input: { readonly walletId: string; readonly password: string }) {
      const phrase = await backgroundZcashWalletRuntime.getSeedPhrase(
        input.password,
        input.walletId
      )
      if (!phrase) return null
      const words = phrase.trim().split(/\s+/)
      if ((words.length !== 12 && words.length !== 24) || words.some(word => word.length === 0)) {
        return null
      }
      return words
    },
    async createAttachedKey(input: {
      readonly password: string
      readonly scheme: 'ed25519' | 'ml-dsa-65'
      readonly chainId: NearAccessKeyChainId
    }) {
      return runCommand(async client => {
        const created = await client.execute(
          {
            operation: 'near.attached-key.create',
            binding: { kind: 'unbound' },
            payload: { password: input.password, scheme: input.scheme, chainId: input.chainId }
          },
          parseAttachedMaterial
        )
        return created
      })
    },
    async derivePublicKey(input: {
      readonly walletId: string
      readonly chainId: NearAccessKeyChainId
      readonly accountIndex: number
    }) {
      const binding = await credentialSession.getCredentialBinding(input.walletId)
      return runCommand(async client => {
        const derived = await client.execute(
          {
            operation: 'account.derive-public',
            binding,
            payload: {
              family: 'near-ml-dsa-65',
              chainId: input.chainId,
              accountIndex: input.accountIndex
            }
          },
          parseRawNearMlDsaAccessKey
        )
        return { publicKey: derived.publicKey, publicKeyHash: derived.publicKeyHash }
      })
    },
    async importPrivateKey(input: {
      readonly walletId: string
      readonly password: string
      readonly privateKey: string
      readonly chainId: NearAccessKeyChainId
    }) {
      let binding
      try {
        binding = await credentialSession.getCredentialBinding(input.walletId)
      } catch {
        throw new NearAccessKeyRequestError('locked')
      }
      try {
        return await runCommand(client =>
          client.execute(
            {
              operation: 'credential.import-private-key',
              binding,
              payload: {
                privateKey: input.privateKey,
                password: input.password,
                chainFamily: 'near',
                chainId: input.chainId,
                returnPublicKey: true
              }
            },
            parseImportedMaterial
          )
        )
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        throw new NearAccessKeyRequestError('invalid-private-key')
      }
    },
    async importMnemonic(input: {
      readonly password: string
      readonly mnemonic: string
      readonly chainId: NearAccessKeyChainId
    }) {
      try {
        return await runCommand(client =>
          client.execute(
            {
              operation: 'near.attached-key.create',
              binding: { kind: 'unbound' },
              payload: {
                password: input.password,
                mnemonic: input.mnemonic,
                chainId: input.chainId
              }
            },
            parseImportedMnemonic
          )
        )
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        throw new NearAccessKeyRequestError('invalid-private-key')
      }
    },
    async exportPrivateKey(input: {
      readonly walletId: string
      readonly accountId: string
      readonly chainId: NearAccessKeyChainId
      readonly password: string
      readonly record: NearAccessKeyRecord
      readonly accountIndex: number
    }) {
      if (input.record.signer.kind === 'attached-key') return exportAttachedKey(input)
      const binding = await credentialSession.getCredentialBinding(input.walletId)
      const exported = await credentialLifecycle.exportPrivateKey({
        keyDomainId: input.walletId,
        accountId: input.accountId,
        chainId: input.chainId,
        password: input.password,
        binding,
        nearScheme: input.record.scheme
      })
      return exported.privateKey
    }
  }
}

function executionSigner(
  rpc: NearAccessKeyRpc,
  keys: ReturnType<typeof createNearAccessKeyStore>
): NearAccessKeyExecutionSigner {
  return {
    async signTransaction(input) {
      try {
        return await withSigner(
          rpc,
          keys,
          input.keyDomainId,
          input.transaction.chainId,
          input.signingPublicKey,
          input.transaction.signerId,
          async client => {
            const prepared = await client.prepare(parseKeyDomainId(input.keyDomainId), {
              kind: 'near-transaction',
              chainId: parseChainId(input.transaction.chainId).id,
              accountIndex: input.accountIndex,
              transaction: {
                chainId: input.transaction.chainId,
                accountIndex: input.transaction.accountIndex,
                signerId: input.transaction.signerId,
                receiverId: input.transaction.receiverId,
                nonce: input.transaction.nonce,
                blockHash: input.transaction.blockHash,
                actions: [...input.transaction.actions]
              }
            })
            return signedTransaction(
              await client.confirm(parseKeyDomainId(input.keyDomainId), prepared.commandId)
            )
          }
        )
      } catch (error) {
        logSignerFailure('sign-transaction', error)
        throw error
      }
    },
    async signMessage(input) {
      try {
        return await withSigner(
          rpc,
          keys,
          input.keyDomainId,
          input.request.chainId,
          input.signingPublicKey,
          input.request.accountId,
          async client => {
            const prepared = await client.prepare(parseKeyDomainId(input.keyDomainId), {
              kind: 'near-nep413-message',
              chainId: parseChainId(input.request.chainId).id,
              accountIndex: input.accountIndex,
              request: { ...input.request }
            })
            return signedMessage(
              await client.confirm(parseKeyDomainId(input.keyDomainId), prepared.commandId)
            )
          }
        )
      } catch (error) {
        logSignerFailure('sign-message', error)
        throw error
      }
    }
  }
}

async function withSigner<T>(
  rpc: NearAccessKeyRpc,
  keys: ReturnType<typeof createNearAccessKeyStore>,
  keyDomainId: string,
  chainId: string,
  publicKey: string,
  nearAccountId: string,
  use: (client: NearMultichainSigningClient) => Promise<T>
): Promise<T> {
  const client = new NearMultichainSigningClient({
    credentials: credentialSession,
    readAccessKey: readNearFullAccessKey((accountId, key, signal) =>
      rpc.getAccessKey(accountId, key, signal)
    ),
    readUnlockPassword: () => credentialSession.getProvisioningPassword(),
    loadAttachedKey,
    resolveSigner: () => resolveSigningRecord(keys, keyDomainId, chainId, publicKey, nearAccountId)
  })
  try {
    return await use(client)
  } catch (error) {
    logSignerFailure('with-signer', error)
    throw error
  } finally {
    await client.destroy()
  }
}

async function verifyNearMessage(request: {
  readonly chainId: NearAccessKeyChainId
  readonly accountId: string
  readonly publicKey: string
  readonly message: string
  readonly recipient: string
  readonly nonce: readonly number[]
  readonly callbackUrl: null
  readonly signature: string
}): Promise<{ readonly signatureValid: boolean }> {
  return runCommand(client =>
    client.execute(
      {
        operation: 'signing.verify',
        binding: { kind: 'unbound' },
        payload: {
          kind: 'near-nep413-message',
          chainId: request.chainId,
          accountId: request.accountId,
          publicKey: request.publicKey,
          message: request.message,
          recipient: request.recipient,
          nonce: [...request.nonce],
          callbackUrl: null,
          signature: request.signature
        }
      },
      parseVerification
    )
  )
}

async function exportAttachedKey(input: {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly password: string
  readonly record: {
    readonly scheme: 'ed25519' | 'ml-dsa-65'
    readonly publicKey: string
    readonly signer: { readonly kind: string; readonly attachmentId?: string }
  }
}): Promise<string> {
  if (input.record.signer.kind !== 'attached-key' || !input.record.signer.attachmentId) {
    throw new NearAccessKeyRequestError('not-signable')
  }
  const attachmentId = input.record.signer.attachmentId
  const slots = await indexedDbNearAttachedKeySlotStore.listByKeyDomain(input.walletId)
  const slot = slots.find(
    item =>
      item.accountId === input.accountId &&
      item.attachmentId === attachmentId &&
      item.publicKey === input.record.publicKey
  )
  if (!slot) throw new NearAccessKeyRequestError('not-signable')
  const vault = await openNearAttachedKeyVault({
    keyDomainId: slot.keyDomainId,
    accountId: slot.accountId,
    attachmentId: slot.attachmentId,
    credentialGenerationId: slot.credentialGenerationId,
    authenticatedVault: slot.authenticatedVault,
    password: input.password
  })
  const binding = await credentialSession.getCredentialBinding(input.walletId)
  const exported = await runCommand(client =>
    client.execute(
      {
        operation: 'credential.export-private-key',
        binding,
        payload: {
          vault,
          password: input.password,
          chainId: input.chainId,
          addressIndex: 0,
          accountIndex: 0,
          nearAttached: true,
          ...(input.record.scheme === 'ml-dsa-65' ? { nearKeyType: 'ml-dsa-65' } : {})
        }
      },
      parseRawExportedPrivateKey
    )
  )
  return exported.privateKey
}

async function resolveSigningRecord(
  keys: ReturnType<typeof createNearAccessKeyStore>,
  keyDomainId: string,
  chainId: string,
  publicKey: string,
  nearAccountId: string
): Promise<NearStoredSigner | null> {
  if (chainId !== 'near:mainnet' && chainId !== 'near:testnet') return null
  const snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
  const keyDomain = snapshot?.keyDomains.find(item => item.id === keyDomainId)
  if (!keyDomain) return null
  const catalog = await keys.readAll()
  const matches = catalog.records.filter(
    record =>
      record.walletId === keyDomainId &&
      record.chainId === chainId &&
      record.publicKey === publicKey
  )
  const record = matches.find(item => item.nearAccountId === nearAccountId) ?? matches[0]
  if (!record) return null
  const credentialSet = await new IndexedDbCredentialRepository().getCredentialSet(
    keyDomain.credentialRef
  )
  return {
    resolved: { scheme: record.scheme, signer: record.signer, publicKey: record.publicKey },
    walletKind:
      keyDomain.source.kind === 'private-key'
        ? 'private-key'
        : keyDomain.source.kind === 'hardware'
          ? 'hardware'
          : 'software',
    accountId: record.accountId,
    ...(credentialSet
      ? { credentialGenerationId: credentialSet.manifest.credentialGenerationId }
      : {}),
    credentialRef: keyDomain.credentialRef
  }
}

async function loadAttachedKey(
  input: NearAttachedKeySlotRequest
): Promise<NearAttachedKeySlotRecord | null> {
  const slots = await indexedDbNearAttachedKeySlotStore.listByKeyDomain(input.keyDomainId)
  const matches = slots.filter(
    slot => slot.accountId === input.accountId && slot.attachmentId === input.attachmentId
  )
  if (input.credentialGenerationId) {
    return (
      matches.find(slot => slot.credentialGenerationId === input.credentialGenerationId) ?? null
    )
  }
  return matches.length === 1 ? (matches[0] ?? null) : null
}

async function readSigner(
  walletId: string,
  accountId: string,
  chainId: NearAccessKeyChainId,
  source: { readonly kind: string; readonly nearKeyType?: 'ed25519' | 'ml-dsa-65' },
  addresses: readonly {
    readonly chainAccountId: string
    readonly scheme: string
    readonly value: string
  }[],
  chainAccountId: string,
  identity: string
) {
  try {
    const walletKind =
      source.kind === 'private-key'
        ? 'private-key'
        : source.kind === 'hardware'
          ? 'hardware'
          : 'software'
    const wallet = nearTransferSigningWallet({
      walletKind,
      ...(source.kind === 'private-key' && source.nearKeyType
        ? { nearKeyType: source.nearKeyType }
        : {}),
      implicitAddress: readStoredNearImplicitAddress(addresses, chainAccountId, identity)
    })
    if (!wallet) return null
    return await resolveNearSigner(walletId, accountId, chainId, wallet)
  } catch {
    return null
  }
}

function classifyWallet(
  source: { readonly kind: string; readonly vendor?: string; readonly mnemonicWordCount?: number },
  derivationScheme: string
): NearAccessKeyAccountContext['walletKind'] | null {
  if (source.kind === 'hardware')
    return deviceOperations(source.vendor, 'near')?.accessKey ? 'hardware' : null
  if (derivationScheme.includes('pea')) return 'pea'
  if (source.kind === 'private-key') return 'private-key'
  if (source.kind === 'software')
    return source.mnemonicWordCount === 24 ? 'mnemonic-24' : 'mnemonic-12'
  return null
}

async function readChainKeys(
  rpc: NearAccessKeyRpc,
  nearAccountId: string,
  signal?: AbortSignal
): Promise<readonly NearChainAccessKey[] | 'missing' | 'unavailable'> {
  try {
    return nearChainAccessKeysFromList(await rpc.listAccessKeys(nearAccountId, signal))
  } catch (error) {
    if (error instanceof NearRpcError && error.code === 'account-not-found') return 'missing'
    return 'unavailable'
  }
}

async function runCommand<T>(use: (client: MultichainCommandClient) => Promise<T>): Promise<T> {
  const client = new MultichainCommandClient(new BackgroundMultichainTransport(), {
    defaultTimeoutMs: 120_000,
    maxTimeoutMs: 120_000
  })
  try {
    return await use(client)
  } finally {
    await client.destroy()
  }
}

function signedTransaction(result: SigningResult): {
  readonly transactionBase64: string
  readonly transactionHash: string
} {
  if (
    result.kind !== 'signed-payload' ||
    result.payload.encoding !== 'base64' ||
    !result.transactionId
  ) {
    const error = new Error('signing-failed')
    logSignerFailure('signed-transaction', error)
    throw error
  }
  return { transactionBase64: result.payload.value, transactionHash: result.transactionId }
}

function signedMessage(result: SigningResult): {
  readonly signatureBase64: string
  readonly publicKey: string
} {
  if (result.kind !== 'signature' || result.signature.encoding !== 'base64') {
    const error = new Error('signing-failed')
    logSignerFailure('signed-message', error)
    throw error
  }
  return { signatureBase64: result.signature.value, publicKey: result.publicKey }
}

function logSignerFailure(stage: string, error: unknown): void {
  const details = error instanceof NearRpcError || error instanceof KeyringError ? [error.code] : []
  logNearAccessKeyFailure(stage, nearAccessKeyErrorName(error), ...details)
}

function parseAttachedMaterial(value: unknown): {
  readonly words: string
  readonly publicKey: string
  readonly vault: RawEncryptedVault
} {
  const record = readResult(value)
  if (typeof record.words !== 'string' || typeof record.publicKey !== 'string') {
    throw new NearAccessKeyRequestError('internal')
  }
  return {
    words: record.words,
    publicKey: record.publicKey,
    vault: parseRawEncryptedVault(record.vault)
  }
}

function parseImportedMaterial(value: unknown): {
  readonly scheme: 'ed25519' | 'ml-dsa-65'
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly vault: RawEncryptedVault
} {
  const record = readResult(value)
  if (
    (record.scheme !== 'ed25519' && record.scheme !== 'ml-dsa-65') ||
    typeof record.publicKey !== 'string' ||
    (record.publicKeyHash !== undefined && typeof record.publicKeyHash !== 'string')
  ) {
    throw new NearAccessKeyRequestError('invalid-private-key')
  }
  return {
    scheme: record.scheme,
    publicKey: record.publicKey,
    ...(typeof record.publicKeyHash === 'string' ? { publicKeyHash: record.publicKeyHash } : {}),
    vault: parseRawEncryptedVault(record.vault)
  }
}

function parseImportedMnemonic(value: unknown): readonly {
  readonly scheme: 'ed25519' | 'ml-dsa-65'
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly vault: RawEncryptedVault
}[] {
  const record = readResult(value)
  if (!Array.isArray(record.keys) || record.keys.length === 0) {
    throw new NearAccessKeyRequestError('invalid-private-key')
  }
  return record.keys.map(item => parseImportedMaterial(item))
}

function parseVerification(value: unknown): { readonly signatureValid: boolean } {
  const record = readResult(value)
  if (typeof record.signatureValid !== 'boolean') throw new NearAccessKeyRequestError('internal')
  return { signatureValid: record.signatureValid }
}

function readResult(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new NearAccessKeyRequestError('internal')
  }
  return value as Record<string, unknown>
}

function extensionPage(messageType: unknown, sender: RuntimeMessageSenderLike): boolean {
  if (typeof messageType !== 'string') return false
  try {
    return isTrustedRuntimeMessageSender(messageType, sender, chrome.runtime.id)
  } catch {
    return false
  }
}

function readScope(
  message: Readonly<Record<string, unknown>>
): { readonly walletId: string; readonly accountId: string } | null {
  if (typeof message.walletId !== 'string' || typeof message.accountId !== 'string') return null
  return { walletId: message.walletId, accountId: message.accountId }
}

function readScheme(value: unknown): 'ed25519' | 'ml-dsa-65' {
  if (value !== 'ed25519' && value !== 'ml-dsa-65')
    throw new NearAccessKeyRequestError('invalid-message')
  return value
}

function readSource(value: unknown): 'wallet-seed' | 'draft' {
  if (value !== 'wallet-seed' && value !== 'draft')
    throw new NearAccessKeyRequestError('invalid-message')
  return value
}

function readId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new NearAccessKeyRequestError('invalid-message')
  return value
}

function readPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new NearAccessKeyRequestError('invalid-message')
  return value
}

function readConfirmIndexes(value: unknown): readonly [number, number] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new NearAccessKeyRequestError('invalid-message')
  }
  const first = value[0]
  const second = value[1]
  if (
    typeof first !== 'number' ||
    typeof second !== 'number' ||
    !Number.isInteger(first) ||
    !Number.isInteger(second) ||
    first < 0 ||
    second < 0 ||
    first > 23 ||
    second > 23 ||
    first === second
  ) {
    throw new NearAccessKeyRequestError('invalid-message')
  }
  return [first, second]
}

function readAnswers(value: unknown): readonly [string, string] {
  if (
    !Array.isArray(value) ||
    value.length !== 2 ||
    typeof value[0] !== 'string' ||
    typeof value[1] !== 'string'
  ) {
    throw new NearAccessKeyRequestError('invalid-message')
  }
  return [value[0], value[1]]
}

function passwordsMatch(left: string, right: string): boolean {
  const encodedLeft = new TextEncoder().encode(left)
  const encodedRight = new TextEncoder().encode(right)
  const length = Math.max(encodedLeft.length, encodedRight.length)
  let difference = encodedLeft.length === encodedRight.length ? 0 : 1
  for (let index = 0; index < length; index += 1) {
    difference |= (encodedLeft[index] ?? 0) ^ (encodedRight[index] ?? 0)
  }
  return difference === 0
}

function chromeAccessKeyStorage(): NearAccessKeyStoragePort {
  return {
    async get(storageKeys) {
      const stored = await chrome.storage.local.get([...storageKeys])
      const result: Record<string, unknown> = {}
      for (const key of storageKeys) {
        if (Object.prototype.hasOwnProperty.call(stored, key)) result[key] = stored[key]
      }
      return result
    },
    async set(values) {
      await chrome.storage.local.set({ ...values })
    }
  }
}
