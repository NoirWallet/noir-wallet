import { bytesToHex, isAddress } from 'viem'
import { parseMultiAccountsExport } from '@/core/wallet/hardware-wallet-data'
import {
  keystonePrivateConfirmation,
  type ConfirmEvmPrivate
} from '@/infrastructure/keyring/hardware-evm-signing-context'
import type { ChainAccount } from '@/core/accounts/domain'
import { createEvmPersonalMessageSummary } from '@/core/keyring/domain/evm-personal-message-summary'
import { hardwareIncognitoPath } from '@/core/wallet/hardware-incognito-path'
import { ledgerNearIncognitoPath } from '@/core/wallet/ledger-derivation-path'
import { sha256 } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import {
  INCOGNITO_DEVICE_PORT,
  INCOGNITO_DEVICE_ROUTE,
  type IncognitoDeviceRequest,
  type LedgerConfirmedAccount
} from '@/lib/hardware-incognito-device'
import { validateLedgerEvmAccount } from '@/lib/ledger/evm-account-export'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { requestKeystoneEvmSignature } from './keystone-evm-message-signing'
import {
  currentSigningHost,
  registeredSigningHost,
  walletHostDocumentMatches,
  type SigningHostBinding
} from './signing-host'

interface PendingSetup {
  tabId?: number
  port?: chrome.runtime.Port
  connect: (port: chrome.runtime.Port) => void
  cancel: (reason: string) => void
}

const requests = new Map<string, PendingSetup>()
const interrupted = 'Incognito setup was interrupted. Review this action again.'
const expired = 'Incognito setup expired. Review this action again.'

type LedgerEvmIncognitoView = Readonly<{
  kind: 'ledger'
  publicPath: string
  publicAddress: string
  incognitoPath: string
  expiresAt: number
}>

type LedgerNearIncognitoView = Readonly<{
  kind: 'ledger'
  chain: 'near'
  nonce: string
  chainId: 'near:mainnet' | 'near:testnet'
  publicPath: string
  publicAddress: string
  publicKey: string
  accountIndex: number
  incognitoPath: string
  expiresAt: number
}>

type LedgerIncognitoView = LedgerEvmIncognitoView | LedgerNearIncognitoView

const LEDGER_INCOGNITO_ROUTE = '/hardware/ledger-incognito'

type PendingLedgerIncognitoBase = {
  readonly requestId: string
  readonly view: LedgerIncognitoView
  readonly hostTabId?: number
  readonly hostDocumentId?: string
  tabId?: number
  submitting: boolean
  readonly validate: () => Promise<void>
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

type PendingLedgerIncognito =
  | (PendingLedgerIncognitoBase & {
      readonly chain: 'evm'
      readonly view: LedgerEvmIncognitoView
      readonly resolve: (account: LedgerConfirmedAccount & { derivationPath: string }) => void
    })
  | (PendingLedgerIncognitoBase & {
      readonly chain: 'near'
      readonly view: LedgerNearIncognitoView
      readonly commit: (verified: unknown, live: () => boolean) => Promise<boolean>
      readonly resolve: (committed: boolean) => void
    })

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
    for (const item of [...ledgerIncognitoRequests.values()]) {
      if (item.tabId === tabId) {
        cancelLedgerIncognitoRequestById(item.requestId, 'Ledger Incognito tab was closed')
      }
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

function notifyLedgerIncognitoHost(
  type: 'LEDGER_INCOGNITO_COMPLETED' | 'LEDGER_INCOGNITO_CANCELLED',
  requestId: string
): void {
  void chrome.runtime.sendMessage({ type, requestId }).catch(() => {})
}

function cancelLedgerIncognitoRequestById(requestId: string, reason: string): void {
  const item = ledgerIncognitoRequests.get(requestId)
  if (!item) return
  ledgerIncognitoRequests.delete(requestId)
  clearTimeout(item.timer)
  item.reject(new Error(reason))
  notifyLedgerIncognitoHost('LEDGER_INCOGNITO_CANCELLED', requestId)
}

export function cancelLedgerIncognitoRequestsForHost(
  binding: SigningHostBinding,
  reason: string
): void {
  for (const item of [...ledgerIncognitoRequests.values()]) {
    if (item.tabId !== undefined) continue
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

function ledgerIncognitoCallerMatches(
  item: PendingLedgerIncognito,
  sender: chrome.runtime.MessageSender
): boolean {
  if (item.tabId !== undefined) {
    return isOwnExtensionRouteSender(sender, chrome.runtime.id, LEDGER_INCOGNITO_ROUTE, {
      tabId: item.tabId
    })
  }
  return ledgerIncognitoHostMatches(item, sender)
}

function ledgerIncognitoTabUrl(requestId: string): string {
  return chrome.runtime.getURL(
    `index.html#${LEDGER_INCOGNITO_ROUTE}?requestId=${encodeURIComponent(requestId)}`
  )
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

function ledgerIncognitoHost(): { hostTabId?: number; hostDocumentId?: string } {
  const host = currentSigningHost()
  const hostTabId = host.hostTabId
  const hostDocumentId = host.hostDocumentId
  if (hostTabId === undefined && hostDocumentId === undefined) {
    throw new Error('Ledger Incognito confirmation requires the wallet')
  }
  if (hostTabId !== undefined && hostDocumentId !== undefined) {
    throw new Error('Invalid Ledger Incognito host')
  }
  return hostTabId !== undefined ? { hostTabId } : { hostDocumentId }
}

function startLedgerIncognitoRequest(item: PendingLedgerIncognito): void {
  ledgerIncognitoRequests.set(item.requestId, item)
  void (async () => {
    await item.validate()
    if (!liveLedgerIncognito(item)) return
    await deliverLedgerIncognitoRequest(item)
  })().catch(error => {
    cancelLedgerIncognitoRequestById(
      item.requestId,
      error instanceof Error ? error.message : interrupted
    )
  })
}

function requestLedgerIncognitoConfirmation(
  view: Omit<LedgerEvmIncognitoView, 'expiresAt'>,
  validate: () => Promise<void>
): Promise<LedgerConfirmedAccount & { derivationPath: string }> {
  const host = ledgerIncognitoHost()
  const requestId = crypto.randomUUID()
  const expiresAt = Date.now() + 5 * 60_000
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => cancelLedgerIncognitoRequestById(requestId, expired),
      expiresAt - Date.now()
    )
    startLedgerIncognitoRequest({
      chain: 'evm',
      requestId,
      view: { ...view, expiresAt },
      ...host,
      submitting: false,
      validate,
      resolve,
      reject,
      timer
    })
  })
}

function requestLedgerNearIncognitoConfirmation(
  request: {
    nonce: string
    chainId: 'near:mainnet' | 'near:testnet'
    publicAddress: string
    publicKey: string
    publicPath: string
    accountIndex: number
  },
  validate: () => Promise<void>,
  commit: (verified: unknown, live: () => boolean) => Promise<boolean>
): Promise<boolean> {
  const host = ledgerIncognitoHost()
  const requestId = crypto.randomUUID()
  const expiresAt = Date.now() + 5 * 60_000
  const incognitoPath = ledgerNearIncognitoPath(request.publicPath)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => cancelLedgerIncognitoRequestById(requestId, expired),
      expiresAt - Date.now()
    )
    startLedgerIncognitoRequest({
      chain: 'near',
      requestId,
      view: {
        kind: 'ledger',
        chain: 'near',
        ...request,
        incognitoPath,
        expiresAt
      },
      ...host,
      submitting: false,
      validate,
      commit,
      resolve,
      reject,
      timer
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
  if (!ledgerIncognitoCallerMatches(item, sender)) {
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
    if (item.chain === 'near') {
      const committed = await item.commit(
        'verified' in response ? response.verified : undefined,
        () => liveLedgerIncognito(item)
      )
      if (!liveLedgerIncognito(item)) throw new Error(interrupted)
      ledgerIncognitoRequests.delete(item.requestId)
      clearTimeout(item.timer)
      item.resolve(committed)
      notifyLedgerIncognitoHost('LEDGER_INCOGNITO_COMPLETED', item.requestId)
      return
    }
    const primary = readLedgerAccount('primary' in response ? response.primary : undefined)
    const incognito = readLedgerAccount('incognito' in response ? response.incognito : undefined)
    if (
      primary.address !== item.view.publicAddress.toLowerCase() ||
      incognito.address === primary.address
    ) {
      throw new Error('Ledger account does not match')
    }
    await item.validate()
    if (!liveLedgerIncognito(item)) throw new Error(interrupted)
    ledgerIncognitoRequests.delete(item.requestId)
    clearTimeout(item.timer)
    item.resolve({ ...incognito, derivationPath: item.view.incognitoPath })
    notifyLedgerIncognitoHost('LEDGER_INCOGNITO_COMPLETED', item.requestId)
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

export async function openLedgerIncognitoTab(
  requestId: unknown,
  sender: chrome.runtime.MessageSender
): Promise<void> {
  if (typeof requestId !== 'string') throw new Error('Invalid Ledger Incognito request')
  const item = ledgerIncognitoRequests.get(requestId)
  if (!item) throw new Error(interrupted)
  if (!ledgerIncognitoHostMatches(item, sender) || item.tabId !== undefined) {
    throw new Error('Ledger Incognito host does not match request')
  }
  if (item.submitting) throw new Error('Ledger Incognito confirmation is already being submitted')
  if (!liveLedgerIncognito(item)) throw new Error(expired)
  const tab = await chrome.tabs.create({ url: ledgerIncognitoTabUrl(requestId) })
  if (tab.id === undefined) throw new Error('Unable to open Ledger Incognito tab')
  if (
    ledgerIncognitoRequests.get(requestId) !== item ||
    item.tabId !== undefined ||
    item.submitting
  ) {
    await chrome.tabs.remove(tab.id)
    throw new Error(interrupted)
  }
  item.tabId = tab.id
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

export const confirmKeystonePrivate = keystonePrivateConfirmation(
  requestKeystoneIncognitoExport,
  confirmKeystone
)
export const confirmLedgerPrivate: ConfirmEvmPrivate = ({ main, validate }) =>
  confirmLedgerIncognito(main.derivationPath, main.address, validate)

export type ConfirmNearPrivate = (
  request: {
    nonce: string
    chainId: 'near:mainnet' | 'near:testnet'
    publicAddress: string
    publicKey: string
    publicPath: string
    accountIndex: number
  },
  validate: () => Promise<void>,
  commit: (verified: unknown, live: () => boolean) => Promise<boolean>
) => Promise<boolean>

export const confirmLedgerNearPrivate: ConfirmNearPrivate = async (request, validate, commit) =>
  requestLedgerNearIncognitoConfirmation(request, validate, commit)
