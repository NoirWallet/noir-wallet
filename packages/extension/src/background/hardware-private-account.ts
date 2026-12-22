import { bytesToHex, isAddress, hexToBytes } from 'viem'
import { ed25519 } from '@noble/curves/ed25519'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import { buildNearDeviceCheckPayloads } from '@/infrastructure/keyring/multichain/near-signing-payload'
import {
  readActiveHardwareCredential,
  recoverActiveIncognitoCommit
} from '@/infrastructure/keyring/active-hardware-credential-inventory'
import { commitHardwareAccountBinding } from '@/infrastructure/keyring/hardware-credential-provisioning'
import { isDevelopmentBuild } from '@/config/build-channel'
import { getNearNetworkConfig } from '@/config/networks'
import { parseChainId } from '@/core/chains/registry'
import {
  nearPublicKeyFromImplicitAccountId,
  supportsNearPrivateExecution
} from '@/core/chains/near'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { findNearIncognitoBinding } from '@/core/wallet/hardware-incognito-binding'
import { ledgerNearIncognitoPath } from '@/core/wallet/ledger-derivation-path'
import { signingAdapter } from './hardware-adapters'
import type { ChainAccount } from '@/core/accounts/domain'
import {
  canSetupEvmPrivateAccount,
  supportsHardwarePrivateAccount
} from '@/core/chains/evm/execution-capability'
import { createEvmPersonalMessageSummary } from '@/core/keyring/domain/evm-personal-message-summary'
import { hardwareIncognitoPath } from '@/core/wallet/hardware-incognito-path'
import {
  parseMultiAccountsExport,
  parseStoredHardwareCredential
} from '@/core/wallet/hardware-wallet-data'
import {
  privateIdentityKind,
  type EvmIdentityContext
} from '@/infrastructure/chains/evm/evm-account-identity'
import {
  HardwareEvmSigningContextResolver,
  provisionHardwarePrivateAccount
} from '@/infrastructure/keyring/hardware-evm-signing-context'
import { sha256 } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { InFlightRequests } from '@/lib/async-utils'
import {
  INCOGNITO_DEVICE_PORT,
  INCOGNITO_DEVICE_ROUTE,
  type IncognitoDeviceRequest,
  type LedgerConfirmedAccount
} from '@/lib/hardware-incognito-device'
import { validateLedgerEvmAccount } from '@/lib/ledger/evm-account-export'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { withUndeletedWalletAccountMetadata } from '@/lib/wallet-metadata-storage'
import type { AccountNetworksCatalog } from './account-networks'
import { credentialSession } from './credential-session'
import { requestKeystoneEvmSignature } from './keystone-evm-message-signing'
import {
  currentSigningHost,
  registeredSigningHost,
  walletHostDocumentMatches,
  type SigningHostBinding
} from './signing-host'

const keyring = {
  storageRepository: new IndexedDbStorageV2Repository(),
  credentialRepository: new IndexedDbCredentialRepository(),
  credentials: credentialSession,
  network: DEFAULT_NETWORK
} as const
const identities = new HardwareEvmSigningContextResolver(keyring)
const setups = new InFlightRequests<boolean>()

interface PendingSetup {
  tabId?: number
  port?: chrome.runtime.Port
  connect: (port: chrome.runtime.Port) => void
  cancel: (reason: string) => void
}

const requests = new Map<string, PendingSetup>()
const interrupted = 'Incognito setup was interrupted. Review this action again.'
const expired = 'Incognito setup expired. Review this action again.'

type LedgerIncognitoView = Readonly<{
  kind: 'ledger'
  publicPath: string
  publicAddress: string
  incognitoPath: string
  expiresAt: number
}>

interface PendingLedgerIncognito {
  readonly requestId: string
  readonly view: LedgerIncognitoView
  readonly hostTabId?: number
  readonly hostDocumentId?: string
  submitting: boolean
  readonly validate: () => Promise<void>
  readonly resolve: (account: LedgerConfirmedAccount & { derivationPath: string }) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const ledgerIncognitoRequests = new Map<string, PendingLedgerIncognito>()

function setupUrl(requestId: string): string {
  return chrome.runtime.getURL(`index.html#${INCOGNITO_DEVICE_ROUTE}?requestId=${requestId}`)
}

export function registerIncognitoDeviceTabLifecycle(): void {
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url === undefined) return
    for (const [requestId, item] of requests) {
      if (item.tabId === tabId && change.url !== setupUrl(requestId)) {
        if (!item.port && change.url === 'about:blank') continue
        item.cancel(interrupted)
      }
    }
  })
  chrome.tabs.onRemoved.addListener(tabId => {
    for (const item of requests.values()) {
      if (item.tabId === tabId) item.cancel(interrupted)
    }
    cancelLedgerIncognitoRequestsForHost({ hostTabId: tabId }, interrupted)
  })
  chrome.runtime.onConnect.addListener(port => {
    if (!port.name.startsWith(INCOGNITO_DEVICE_PORT)) return
    const requestId = port.name.slice(INCOGNITO_DEVICE_PORT.length)
    const item = requests.get(requestId)
    const sender = port.sender
    if (
      !item ||
      item.port ||
      item.tabId === undefined ||
      sender?.frameId !== 0 ||
      !isOwnExtensionRouteSender(sender, chrome.runtime.id, INCOGNITO_DEVICE_ROUTE, {
        tabId: item.tabId
      }) ||
      sender.tab?.url !== setupUrl(requestId) ||
      (sender.url?.includes('#') && sender.url !== sender.tab.url)
    ) {
      port.disconnect()
      return
    }
    item.connect(port)
  })
}

export function cancelIncognitoDeviceRequests(reason: string): void {
  for (const item of requests.values()) item.cancel(reason)
  for (const requestId of [...ledgerIncognitoRequests.keys()]) {
    cancelLedgerIncognitoRequestById(requestId, reason)
  }
}

function cancelLedgerIncognitoRequestById(requestId: string, reason: string): void {
  const item = ledgerIncognitoRequests.get(requestId)
  if (!item) return
  ledgerIncognitoRequests.delete(requestId)
  clearTimeout(item.timer)
  item.reject(new Error(reason))
}

export function cancelLedgerIncognitoRequestsForHost(
  binding: SigningHostBinding,
  reason: string
): void {
  for (const item of [...ledgerIncognitoRequests.values()]) {
    if (binding.hostTabId !== undefined && item.hostTabId === binding.hostTabId) {
      cancelLedgerIncognitoRequestById(item.requestId, reason)
    }
    if (binding.hostDocumentId !== undefined && item.hostDocumentId === binding.hostDocumentId) {
      cancelLedgerIncognitoRequestById(item.requestId, reason)
    }
  }
}

function ledgerIncognitoHostMatches(
  item: PendingLedgerIncognito,
  sender: chrome.runtime.MessageSender
): boolean {
  if (!registeredSigningHost(sender)) return false
  if (item.hostTabId !== undefined) {
    return sender.tab?.id === item.hostTabId
  }
  return item.hostDocumentId !== undefined && walletHostDocumentMatches(sender, item.hostDocumentId)
}

function liveLedgerIncognito(item: PendingLedgerIncognito): boolean {
  if (Date.now() >= item.view.expiresAt) {
    cancelLedgerIncognitoRequestById(item.requestId, expired)
    return false
  }
  return ledgerIncognitoRequests.get(item.requestId) === item
}

async function deliverLedgerIncognitoRequest(item: PendingLedgerIncognito): Promise<void> {
  if (item.hostDocumentId !== undefined) {
    await chrome.runtime.sendMessage({
      type: 'LEDGER_INLINE_INCOGNITO',
      requestId: item.requestId,
      hostDocumentId: item.hostDocumentId
    })
    return
  }
  if (item.hostTabId === undefined) {
    throw new Error('Ledger Incognito confirmation requires the wallet')
  }
  await chrome.tabs.sendMessage(item.hostTabId, {
    type: 'LEDGER_INLINE_INCOGNITO',
    requestId: item.requestId
  })
}

function requestLedgerIncognitoConfirmation(
  view: Omit<LedgerIncognitoView, 'expiresAt'>,
  validate: () => Promise<void>
): Promise<LedgerConfirmedAccount & { derivationPath: string }> {
  const host = currentSigningHost()
  const hostTabId = host.hostTabId
  const hostDocumentId = host.hostDocumentId
  if (hostTabId === undefined && hostDocumentId === undefined) {
    throw new Error('Ledger Incognito confirmation requires the wallet')
  }
  if (hostTabId !== undefined && hostDocumentId !== undefined) {
    throw new Error('Invalid Ledger Incognito host')
  }
  const requestId = crypto.randomUUID()
  const expiresAt = Date.now() + 5 * 60_000
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => cancelLedgerIncognitoRequestById(requestId, expired),
      expiresAt - Date.now()
    )
    const item: PendingLedgerIncognito = {
      requestId,
      view: { ...view, expiresAt },
      ...(hostTabId !== undefined ? { hostTabId } : { hostDocumentId }),
      submitting: false,
      validate,
      resolve,
      reject,
      timer
    }
    ledgerIncognitoRequests.set(requestId, item)
    void (async () => {
      await validate()
      if (!liveLedgerIncognito(item)) return
      await deliverLedgerIncognitoRequest(item)
    })().catch(error => {
      cancelLedgerIncognitoRequestById(
        requestId,
        error instanceof Error ? error.message : interrupted
      )
    })
  })
}

export async function getLedgerIncognitoRequest(
  requestId: unknown,
  sender: chrome.runtime.MessageSender
): Promise<LedgerIncognitoView & { readonly requestId: string }> {
  if (typeof requestId !== 'string') throw new Error('Invalid Ledger Incognito request')
  const item = ledgerIncognitoRequests.get(requestId)
  if (!item) throw new Error(interrupted)
  if (!ledgerIncognitoHostMatches(item, sender)) {
    throw new Error('Ledger Incognito host does not match request')
  }
  if (item.submitting) throw new Error('Ledger Incognito confirmation is already being submitted')
  if (!liveLedgerIncognito(item)) throw new Error(expired)
  await item.validate()
  if (!liveLedgerIncognito(item)) throw new Error(interrupted)
  if (item.submitting) throw new Error('Ledger Incognito confirmation is already being submitted')
  return { ...item.view, requestId: item.requestId }
}

export async function submitLedgerIncognitoResponse(
  requestId: unknown,
  response: unknown,
  sender: chrome.runtime.MessageSender
): Promise<void> {
  const view = await getLedgerIncognitoRequest(requestId, sender)
  const item = ledgerIncognitoRequests.get(view.requestId)
  if (!item) throw new Error(interrupted)
  if (item.submitting) throw new Error('Ledger Incognito confirmation is already being submitted')
  item.submitting = true
  try {
    if (
      !response ||
      typeof response !== 'object' ||
      !('kind' in response) ||
      response.kind !== 'ledger'
    ) {
      throw new Error('Invalid device response')
    }
    const primary = readLedgerAccount('primary' in response ? response.primary : undefined)
    const incognito = readLedgerAccount('incognito' in response ? response.incognito : undefined)
    if (
      primary.address !== view.publicAddress.toLowerCase() ||
      incognito.address === primary.address
    ) {
      throw new Error('Ledger account does not match')
    }
    await item.validate()
    if (!liveLedgerIncognito(item)) throw new Error(interrupted)
    ledgerIncognitoRequests.delete(item.requestId)
    clearTimeout(item.timer)
    item.resolve({ ...incognito, derivationPath: view.incognitoPath })
  } catch (error) {
    const reason =
      error instanceof Error && /expired|interrupted|locked/i.test(error.message)
        ? error.message
        : 'Unable to verify the Incognito device response'
    cancelLedgerIncognitoRequestById(item.requestId, reason)
    throw new Error(reason)
  }
}

export async function cancelLedgerIncognitoRequest(
  requestId: unknown,
  sender: chrome.runtime.MessageSender
): Promise<void> {
  await getLedgerIncognitoRequest(requestId, sender)
  if (typeof requestId !== 'string') throw new Error('Invalid Ledger Incognito request')
  cancelLedgerIncognitoRequestById(requestId, 'Ledger Incognito confirmation was cancelled')
}

function requestDevice<Result>(
  request: IncognitoDeviceRequest,
  validate: () => Promise<void>,
  parse: (response: Record<string, unknown>, live: () => boolean) => Result | Promise<Result>
): Promise<Result> {
  const requestId = crypto.randomUUID()
  const expiresAt = Date.now() + 5 * 60_000
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => cancel(expired), expiresAt - Date.now())
    const finish = () => {
      requests.delete(requestId)
      clearTimeout(timer)
      item.port?.disconnect()
    }
    const cancel = (reason: string) => {
      if (!requests.has(requestId)) return
      finish()
      reject(new Error(reason))
    }
    const live = () => {
      if (Date.now() >= expiresAt) cancel(expired)
      return requests.has(requestId)
    }
    const submit = async (response: unknown) => {
      if (!live()) return
      try {
        if (
          !response ||
          typeof response !== 'object' ||
          !('kind' in response) ||
          response.kind !== request.kind
        )
          throw new Error('Invalid device response')
        await validate()
        if (!live()) return
        const result = await parse(response, live)
        if (!live()) return
        item.port?.postMessage('accepted')
        finish()
        resolve(result)
      } catch {
        cancel('Unable to verify the Incognito device response')
      }
    }
    const connect = async (port: chrome.runtime.Port) => {
      item.port = port
      port.onDisconnect.addListener(() => cancel(interrupted))
      try {
        if (!live()) return
        await validate()
        if (!live()) return
        const receive = (response: unknown) => {
          if (response === 'keep-alive') return
          port.onMessage.removeListener(receive)
          void submit(response)
        }
        port.onMessage.addListener(receive)
        port.postMessage({ ...request, expiresAt })
      } catch {
        cancel(interrupted)
      }
    }
    const item: PendingSetup = { connect, cancel }
    requests.set(requestId, item)
    const open = async () => {
      await validate()
      if (!live()) return
      const { id } = await chrome.tabs.create({ url: 'about:blank' })
      if (id === undefined) throw new Error('Unable to open Incognito setup')
      item.tabId = id
      if (!live()) {
        await chrome.tabs.remove(id)
        return
      }
      try {
        await chrome.tabs.update(id, { url: setupUrl(requestId) })
      } catch (error) {
        void chrome.tabs.remove(id).catch(() => {})
        throw error
      }
    }
    void open().catch(() => cancel(interrupted))
  })
}

function readLedgerAccount(value: unknown): LedgerConfirmedAccount {
  if (
    !value ||
    typeof value !== 'object' ||
    !('address' in value) ||
    typeof value.address !== 'string' ||
    !('publicKey' in value) ||
    typeof value.publicKey !== 'string'
  ) {
    throw new Error('Invalid Ledger account')
  }
  return validateLedgerEvmAccount({ address: value.address, publicKey: value.publicKey })
}

export async function confirmLedgerIncognito(
  publicPath: string,
  publicAddress: string,
  validate: () => Promise<void>
) {
  if (!isAddress(publicAddress)) throw new Error('Invalid Ledger Public address')
  const incognitoPath = hardwareIncognitoPath(publicPath)
  return requestLedgerIncognitoConfirmation(
    { kind: 'ledger', publicPath, publicAddress, incognitoPath },
    validate
  )
}

export function requestKeystoneIncognitoExport(validate: () => Promise<void>) {
  return requestDevice({ kind: 'keystone' }, validate, ({ accountExport }) => {
    const parsed = parseMultiAccountsExport(accountExport)
    if (!parsed.capabilities.includes('evm')) throw new Error('Missing Keystone EVM account')
    return parsed.accountExport
  })
}

export async function prepareNearIncognito(
  scope: DAppExecutionModeScope,
  catalog: AccountNetworksCatalog | null,
  available: () => boolean
) {
  const { chainId } = getNearNetworkConfig(DEFAULT_NETWORK)
  const account = catalog?.accounts.find(item => item.active)
  if (
    !isDevelopmentBuild() ||
    scope.network !== DEFAULT_NETWORK ||
    !available() ||
    !account ||
    account.walletId !== scope.keyDomainId ||
    account.accountId !== scope.accountId ||
    !account.networks.some(entry => entry.chainId === chainId)
  )
    throw new Error(interrupted)
  const epoch = await credentialSession.getUnlockEpoch()
  const snapshot = await readActiveStorageV2Snapshot(keyring.storageRepository)
  const domain = snapshot?.keyDomains.find(item => item.id === scope.keyDomainId)
  if (
    !epoch ||
    !snapshot ||
    !domain ||
    domain.source.kind !== 'hardware' ||
    !supportsNearPrivateExecution(domain.source)
  )
    throw new Error(interrupted)
  const adapter = signingAdapter(domain.source.vendor)?.near
  if (!adapter) throw new Error(interrupted)
  const primary = await adapter.resolveAccount(
    domain.id,
    parseChainId(chainId).id,
    account.accountIndex,
    snapshot
  )
  const target = ledgerNearIncognitoPath(primary.path)
  const pointer = await keyring.storageRepository.getActivePointer()
  if (!pointer || pointer.generationId !== snapshot.manifest.generationId)
    throw new Error(interrupted)
  const nonce = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
  const registered = snapshot.chainAccounts.filter(item => item.scope.chainId === chainId)
  if (
    registered.some(item => item.scope.keyDomainId === domain.id && item.derivation.path === target)
  ) {
    throw new Error('NEAR path already registered')
  }
  const validate = async () => {
    const current = await readActiveStorageV2Snapshot(keyring.storageRepository)
    if (
      !current ||
      current.manifest.generationId !== snapshot.manifest.generationId ||
      current.manifest.activeAccount?.keyDomainId !== domain.id ||
      current.manifest.activeAccount.accountId !== scope.accountId ||
      (await credentialSession.getUnlockEpoch()) !== epoch ||
      !available()
    )
      throw new Error(interrupted)
  }
  const key = JSON.stringify([
    'near',
    epoch,
    snapshot.manifest.generationId,
    domain.id,
    scope.accountId
  ])
  return () =>
    setups.get(key) ??
    setups.start([key], () =>
      requestDevice(
        {
          kind: 'ledger',
          chain: 'near',
          nonce,
          chainId,
          publicAddress: primary.address,
          publicKey: primary.publicKey,
          publicPath: primary.path,
          accountIndex: account.accountIndex
        },
        validate,
        async ({ verified }, live) => {
          if (
            !verified ||
            typeof verified !== 'object' ||
            !('address' in verified) ||
            typeof verified.address !== 'string' ||
            !('publicKey' in verified) ||
            !('signatures' in verified) ||
            !Array.isArray(verified.signatures) ||
            verified.signatures.length !== 2 ||
            nearPublicKeyFromImplicitAccountId(verified.address) !== verified.publicKey ||
            verified.publicKey === primary.publicKey ||
            registered.some(
              item =>
                item.identity.kind === 'account-identifier' &&
                item.identity.value === verified.address
            )
          ) {
            throw new Error('Invalid NEAR verification result')
          }
          const { address, publicKey, signatures } = verified
          const payloads = await buildNearDeviceCheckPayloads(
            parseChainId(chainId).id,
            account.accountIndex,
            publicKey,
            address,
            nonce
          )
          for (const [index, payload] of payloads.entries()) {
            const digest = await crypto.subtle.digest(
              'SHA-256',
              new Uint8Array(base64ToBytes(payload.payloadBase64))
            )
            const signature = signatures[index]
            if (
              typeof signature !== 'string' ||
              signature.length !== 88 ||
              !ed25519.verify(
                base64ToBytes(signature),
                new Uint8Array(digest),
                hexToBytes(`0x${address}`),
                { zip215: false }
              )
            )
              throw new Error('Invalid NEAR proof')
          }
          const current = async () => {
            await validate()
            if (!live()) throw new Error(interrupted)
          }
          await withUndeletedWalletAccountMetadata(
            domain.id,
            account.accountId,
            DEFAULT_NETWORK,
            async () => {
              await current()
              const password = await credentialSession.getProvisioningPassword()
              const repository = keyring.credentialRepository
              await recoverActiveIncognitoCommit(repository, snapshot, password)
              const credential = await readActiveHardwareCredential(
                repository,
                snapshot,
                domain.id,
                password
              )
              const prior =
                'incognitoBindings' in credential ? (credential.incognitoBindings ?? []) : []
              for (const other of snapshot.keyDomains) {
                if (other.source.kind !== 'hardware' || !other.source.capabilities.includes('near'))
                  continue
                const stored =
                  other.id === domain.id
                    ? credential
                    : await readActiveHardwareCredential(repository, snapshot, other.id, password)
                if (
                  'incognitoBindings' in stored &&
                  stored.incognitoBindings?.some(item => item.address === address)
                )
                  throw new Error('NEAR address already registered')
                if (
                  stored.accountExport.protocol === 'ledger-accounts-v1' &&
                  stored.accountExport.accounts.some(
                    item => item.family === 'near' && item.address === address
                  )
                )
                  throw new Error('NEAR address is Public')
              }
              const updated = parseStoredHardwareCredential({
                ...credential,
                incognitoBindings: [
                  ...prior,
                  {
                    scheme: 'hardware-incognito-near-v1',
                    publicPath: primary.path,
                    publicAddress: primary.address,
                    derivationPath: target,
                    address,
                    publicKey
                  }
                ]
              })
              const saved = await commitHardwareAccountBinding(
                keyring,
                { snapshot, pointer, domain, password },
                updated,
                current
              )
              const reread = await readActiveHardwareCredential(
                repository,
                saved,
                domain.id,
                password
              )
              if (JSON.stringify(updated) !== JSON.stringify(reread))
                throw new Error('NEAR binding was not saved')
            }
          )
          await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
          return true
        }
      )
    )
}

export function isBoundPrivateMove(
  catalog: AccountNetworksCatalog,
  chainId: string,
  recipient: string,
  withdraw: boolean
) {
  const active = catalog.accounts.find(account => account.active)
  if (!active || !supportsHardwarePrivateAccount(active.walletSource)) return false
  const network = active.networks.find(item => item.chainId === chainId)
  const main = network?.addresses.find(item => item.preferredForReceive)?.value
  const bound = network?.privateExecutionAddress
  return Boolean(
    main && bound && (withdraw ? main : bound).toLowerCase() === recipient.toLowerCase()
  )
}

export async function readHardwarePrivateAddress(account: ChainAccount, requireActive = false) {
  const { chainId, keyDomainId, accountId } = account.scope
  if (chainId !== getNearNetworkConfig(DEFAULT_NETWORK).chainId)
    return identities.readPrivateAddress(account, requireActive)
  const epoch = await credentialSession.getUnlockEpoch()
  const snapshot = await readActiveStorageV2Snapshot(keyring.storageRepository)
  if (!epoch || !snapshot || account.identity.kind !== 'account-identifier') return undefined
  if (
    requireActive &&
    (snapshot.manifest.activeAccount?.keyDomainId !== keyDomainId ||
      snapshot.manifest.activeAccount.accountId !== accountId)
  )
    return undefined
  const publicAddress = account.identity.value
  if (
    !snapshot.chainAccounts.some(
      item =>
        item.scope.chainId === chainId &&
        item.scope.keyDomainId === keyDomainId &&
        item.scope.accountId === accountId &&
        item.derivation.path === account.derivation.path &&
        item.identity.kind === 'account-identifier' &&
        item.identity.value === publicAddress
    )
  )
    return undefined
  const password = await credentialSession.getProvisioningPassword()
  const repository = keyring.credentialRepository
  await recoverActiveIncognitoCommit(repository, snapshot, password)
  const credential = await readActiveHardwareCredential(repository, snapshot, keyDomainId, password)
  if (!('incognitoBindings' in credential) || (await credentialSession.getUnlockEpoch()) !== epoch)
    return undefined
  return findNearIncognitoBinding(
    credential.incognitoBindings,
    account.derivation.path,
    publicAddress
  )?.address
}

async function confirmKeystone(
  account: ChainAccount,
  candidate: { address: string; derivationPath: string; masterFingerprintHex: string },
  validate: () => Promise<void>,
  expiresAt: number
) {
  const bytes = new TextEncoder().encode(
    `Noir Wallet: confirm this Incognito address.\nAddress: ${candidate.address}\nChallenge: ${crypto.randomUUID()}\nExpires: ${new Date(expiresAt).toISOString()}`
  )
  const digestHex = await sha256(bytes)
  await validate()
  await requestKeystoneEvmSignature(
    {
      kind: 'personal-sign',
      messageHex: bytesToHex(bytes),
      address: candidate.address,
      derivationPath: candidate.derivationPath,
      masterFingerprintHex: candidate.masterFingerprintHex
    },
    {
      scope: account.scope,
      expiresAt,
      validate,
      payloadFingerprint: { algorithm: 'sha256', digestHex },
      summary: createEvmPersonalMessageSummary(
        account.scope.chainId,
        candidate.address,
        bytes,
        digestHex
      )
    }
  )
}

async function setup(context: EvmIdentityContext, epoch: string, available: () => boolean) {
  const { chainAccount: account, keyDomainSource } = context
  const { keyDomainId, accountId } = account.scope
  const changed = await provisionHardwarePrivateAccount(keyring, account, {
    epoch,
    available,
    enabled: canSetupEvmPrivateAccount(keyDomainSource, DEFAULT_NETWORK),
    withAccountLock: commit =>
      withUndeletedWalletAccountMetadata(keyDomainId, accountId, DEFAULT_NETWORK, commit),
    confirmLedger: confirmLedgerIncognito,
    scanKeystone: requestKeystoneIncognitoExport,
    confirmKeystone: (candidate, validate, expiresAt) =>
      confirmKeystone(account, candidate, validate, expiresAt)
  })
  if (changed) await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
  return true
}

export async function prepareHardwareIncognito(
  context: EvmIdentityContext,
  available: () => boolean
) {
  if (!available() || privateIdentityKind(context.keyDomainSource) !== 'bound') {
    throw new Error('Incognito is unavailable for this account.')
  }
  const epoch = await credentialSession.getUnlockEpoch()
  if (!epoch) throw new Error('Wallet is locked')
  const { scope } = context.chainAccount
  const key = JSON.stringify([epoch, context.generationId, scope.keyDomainId, scope.accountId])
  return () => setups.get(key) ?? setups.start([key], () => setup(context, epoch, available))
}
