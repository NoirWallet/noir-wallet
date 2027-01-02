import { SCHEMA_EXPECTATIONS } from '@/core/keyring/domain/signing-summary-validation'
import { parseChainId, type ChainFamily } from '@/core/chains/registry'
import { parseDappSiteKey } from '@/core/dapp/site-scope'
import type { LedgerEvmSigningRequest, LedgerEvmSigningResponse } from '@/lib/ledger/evm'
import type {
  LedgerBitcoinSigningRequest,
  LedgerBitcoinSigningResponse
} from '@/lib/ledger/bitcoin'
import type { LedgerSolanaSigningRequest, LedgerSolanaSigningResponse } from '@/lib/ledger/solana'
import type { LedgerNearSigningRequest, LedgerNearSigningResponse } from '@/lib/ledger/near'
import type { DeviceSigningBinding } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import {
  parseLedgerSigningRequest,
  parseLedgerSigningSummary,
  type LedgerDeviceSigningRequest,
  type LedgerDeviceSigningResponse,
  type LedgerPendingSigning
} from '@/core/keyring/protocol/ledger-signing'
import { reportInlineSigningFailure } from '@/lib/inline-signing'
import { sidePanelApprovalDocumentMatches } from '../surface/extension-prompt-surface'
import { mergeSigningHost, walletHostDocumentMatches } from './signing-host'

type LedgerSigningBinding = DeviceSigningBinding &
  Pick<LedgerPendingSigning, 'displayTokenMetadata'>
interface WaitingRequest {
  record: LedgerPendingSigning
  submitting: boolean
  readonly binding: LedgerSigningBinding
  readonly resolve: (response: LedgerDeviceSigningResponse) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly abort: () => void
}
const waiting = new Map<string, WaitingRequest>()
export function hasPendingLedgerSigning(): boolean {
  return waiting.size > 0
}

const storageKey = (id: string) => `ledger_signing_${id}`
function ledgerSignTabUrl(requestId: string): string {
  return chrome.runtime.getURL(
    `index.html#/hardware/ledger-sign?requestId=${encodeURIComponent(requestId)}`
  )
}
let validateScope: (
  scope: LedgerSigningBinding['scope'],
  family: ChainFamily
) => Promise<void> = async () => {
  throw new Error('Ledger signing runtime is not ready')
}

export function configureLedgerSigningCoordinator(guard: typeof validateScope): void {
  validateScope = guard
}

async function digest(value: unknown): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
    )
  ]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}
async function validate(item: WaitingRequest): Promise<void> {
  if (Date.now() >= item.record.expiresAt)
    throw new Error('Ledger request expired. Review this action again.')
  item.binding.signal?.throwIfAborted()
  await validateScope(item.record.scope, SCHEMA_EXPECTATIONS[item.record.summary.schema].family)
  await item.binding.validate()
  item.binding.signal?.throwIfAborted()
  if (Date.now() >= item.record.expiresAt)
    throw new Error('Ledger request expired. Review this action again.')
  if ((await digest(item.record.request)) !== item.record.requestDigest)
    throw new Error('Ledger signing payload changed')
}
function cleanup(id: string): WaitingRequest | undefined {
  const item = waiting.get(id)
  if (!item) return undefined
  waiting.delete(id)
  clearTimeout(item.timer)
  item.binding.signal?.removeEventListener('abort', item.abort)
  return item
}
export async function cancelLedgerSigning(
  id: string,
  reason = 'Ledger request was cancelled'
): Promise<void> {
  const item = cleanup(id)
  item?.reject(new Error(reason))
  await chrome.storage.session.remove(storageKey(id)).catch(() => {})
  if (item?.record.tabId !== undefined || item?.record.hostDocumentId !== undefined) {
    void chrome.runtime
      .sendMessage({ type: 'LEDGER_SIGNING_CANCELLED', requestId: id })
      .catch(() => {})
  }
}
export async function cancelAllLedgerSigning(reason: string): Promise<void> {
  await Promise.all([...waiting.keys()].map(id => cancelLedgerSigning(id, reason)))
  // Native EVM/Bitcoin tabs resume durable transfer records without an in-memory request.
  await chrome.runtime.sendMessage({ type: 'LEDGER_SIGNING_CANCELLED' }).catch(() => {})
}
export async function cancelLedgerSigningForHost(
  host: { readonly hostTabId?: number; readonly hostDocumentId?: string },
  reason = 'Ledger approval was closed'
): Promise<void> {
  if (host.hostTabId === undefined && host.hostDocumentId === undefined) return
  const ids = [...waiting.entries()]
    .filter(([, item]) => {
      if (host.hostTabId !== undefined && item.record.tabId === host.hostTabId) return true
      return host.hostDocumentId !== undefined && item.record.hostDocumentId === host.hostDocumentId
    })
    .map(([id]) => id)
  await Promise.all(ids.map(id => cancelLedgerSigning(id, reason)))
}

export function requestLedgerSignature(
  request: LedgerEvmSigningRequest,
  binding: LedgerSigningBinding
): Promise<LedgerEvmSigningResponse>
export function requestLedgerSignature(
  request: LedgerBitcoinSigningRequest,
  binding: LedgerSigningBinding
): Promise<LedgerBitcoinSigningResponse>
export function requestLedgerSignature(
  request: LedgerSolanaSigningRequest,
  binding: LedgerSigningBinding
): Promise<LedgerSolanaSigningResponse>
export function requestLedgerSignature(
  request: LedgerNearSigningRequest,
  binding: LedgerSigningBinding
): Promise<LedgerNearSigningResponse>
export async function requestLedgerSignature(
  request: LedgerDeviceSigningRequest,
  binding: LedgerSigningBinding
): Promise<LedgerDeviceSigningResponse> {
  binding = mergeSigningHost(binding)
  const hostTabId = binding.hostTabId
  const hostDocumentId = binding.hostDocumentId
  let delivered = false
  let requestId: string | undefined
  let result: Promise<LedgerDeviceSigningResponse> | undefined
  try {
    if (hostTabId !== undefined && (!Number.isSafeInteger(hostTabId) || hostTabId < 0)) {
      throw new Error('Invalid Ledger approval tab')
    }
    if (
      hostDocumentId !== undefined &&
      (hostDocumentId.length === 0 || hostDocumentId.length > 200)
    ) {
      throw new Error('Invalid Ledger approval surface')
    }
    if (hostTabId !== undefined && hostDocumentId !== undefined) {
      throw new Error('Invalid Ledger approval surface')
    }
    if (
      !Number.isSafeInteger(binding.expiresAt) ||
      binding.expiresAt <= Date.now() ||
      binding.expiresAt > Date.now() + 10 * 60_000
    )
      throw new Error('Invalid Ledger request expiry')
    const origin = binding.origin
    if (origin !== undefined) parseDappSiteKey(origin)
    const chainId = parseChainId(binding.scope.chainId).id
    const summary = parseLedgerSigningSummary(
      parseLedgerSigningRequest(request, chainId),
      chainId,
      binding.summary
    )
    const { family } = SCHEMA_EXPECTATIONS[summary.schema]
    await validateScope(binding.scope, family)
    await binding.validate()
    binding.signal?.throwIfAborted()
    const signingId = crypto.randomUUID()
    requestId = signingId
    // Display metadata is not part of the signed request, so it stays out of requestDigest.
    const displayTokenMetadata =
      family === 'evm' && binding.displayTokenMetadata && binding.displayTokenMetadata.length > 0
        ? binding.displayTokenMetadata
        : undefined
    const record: LedgerPendingSigning = Object.freeze({
      requestId: signingId,
      request,
      scope: binding.scope,
      payloadFingerprint: binding.payloadFingerprint,
      expiresAt: binding.expiresAt,
      ...(origin === undefined ? {} : { origin }),
      ...(binding.purpose ? { purpose: binding.purpose } : {}),
      summary,
      ...(displayTokenMetadata ? { displayTokenMetadata } : {}),
      ...(binding.clusterTransfer ? { clusterTransfer: binding.clusterTransfer } : {}),
      requestDigest: await digest(request)
    })
    binding.signal?.throwIfAborted()
    let resolve!: (response: LedgerDeviceSigningResponse) => void
    let reject!: (error: Error) => void
    result = new Promise<LedgerDeviceSigningResponse>((done, fail) => {
      resolve = done
      reject = fail
    })
    // Attach a handler before asynchronous tab creation can fail or cancellation can fire.
    void result.catch(() => {})
    const abort = () => {
      void cancelLedgerSigning(signingId)
    }
    const timer = setTimeout(() => {
      void cancelLedgerSigning(signingId, 'Ledger request expired. Review this action again.')
    }, binding.expiresAt - Date.now())
    const item: WaitingRequest = {
      record,
      submitting: false,
      binding,
      resolve,
      reject,
      timer,
      abort
    }
    waiting.set(signingId, item)
    binding.signal?.addEventListener('abort', abort, { once: true })
    if (binding.signal?.aborted) abort()
    await chrome.storage.session.set({ [storageKey(signingId)]: record })
    if (!waiting.has(signingId)) {
      await chrome.storage.session.remove(storageKey(signingId)).catch(() => {})
      return result
    }
    if (hostDocumentId !== undefined) {
      item.record = Object.freeze({ ...record, hostDocumentId })
      await chrome.storage.session.set({ [storageKey(signingId)]: item.record })
      if (!waiting.has(signingId)) return result
      await chrome.runtime.sendMessage({
        type: 'LEDGER_INLINE_SIGNING',
        requestId: signingId,
        hostDocumentId
      })
      delivered = true
    } else if (hostTabId !== undefined) {
      item.record = Object.freeze({ ...record, tabId: hostTabId })
      await chrome.storage.session.set({ [storageKey(signingId)]: item.record })
      if (!waiting.has(signingId)) return result
      await chrome.tabs.sendMessage(hostTabId, {
        type: 'LEDGER_INLINE_SIGNING',
        requestId: signingId
      })
      delivered = true
    } else {
      const tab = await chrome.tabs.create({ url: ledgerSignTabUrl(signingId) })
      if (tab.id === undefined) throw new Error('Unable to open Ledger signing tab')
      if (!waiting.has(signingId)) {
        await chrome.tabs.remove(tab.id)
        return result
      }
      item.record = Object.freeze({ ...record, tabId: tab.id })
      await chrome.storage.session.set({ [storageKey(signingId)]: item.record })
    }
  } catch (error) {
    if (requestId && waiting.has(requestId)) {
      await cancelLedgerSigning(
        requestId,
        error instanceof Error ? error.message : 'Unable to open Ledger signing tab'
      )
    }
    if (hostDocumentId !== undefined && !delivered) {
      await reportInlineSigningFailure(undefined, error, hostDocumentId)
    } else if (hostTabId !== undefined && !delivered) {
      await reportInlineSigningFailure(hostTabId, error)
    }
    if (!result) throw error
  }
  if (!result) throw new Error('Unable to open Ledger signing tab')
  return result
}

function ledgerCallerMatches(
  record: LedgerPendingSigning,
  tabId: number | undefined,
  sender?: chrome.runtime.MessageSender
): boolean {
  if (record.tabId !== undefined && tabId !== undefined && record.tabId === tabId) return true
  return (
    record.hostDocumentId !== undefined &&
    sender !== undefined &&
    (sidePanelApprovalDocumentMatches(sender, record.hostDocumentId) ||
      walletHostDocumentMatches(sender, record.hostDocumentId))
  )
}

export async function openLedgerSigningTab(
  requestId: unknown,
  approvalTabId: number | undefined,
  sender?: chrome.runtime.MessageSender
): Promise<void> {
  if (typeof requestId !== 'string') throw new Error('Invalid Ledger request')
  const item = waiting.get(requestId)
  if (!item) throw new Error('Ledger signing was interrupted. Review this action again.')
  const matchesTab =
    approvalTabId !== undefined &&
    item.record.tabId !== undefined &&
    item.record.tabId === approvalTabId
  const matchesPanel =
    item.record.tabId === undefined && ledgerCallerMatches(item.record, undefined, sender)
  if (!matchesTab && !matchesPanel) {
    throw new Error('Ledger signing tab does not match request')
  }
  if (item.submitting) throw new Error('Ledger signing is already being submitted')
  const tab = await chrome.tabs.create({ url: ledgerSignTabUrl(requestId) })
  if (tab.id === undefined) throw new Error('Unable to open Ledger signing tab')
  if (waiting.get(requestId) !== item || item.record.tabId !== approvalTabId || item.submitting) {
    await chrome.tabs.remove(tab.id)
    throw new Error('Ledger signing was interrupted. Review this action again.')
  }
  item.record = Object.freeze({ ...item.record, tabId: tab.id })
  await chrome.storage.session.set({ [storageKey(requestId)]: item.record })
  if (waiting.get(requestId) !== item) {
    await chrome.tabs.remove(tab.id)
    throw new Error('Ledger signing was interrupted. Review this action again.')
  }
}

export async function getLedgerSigningRequest(
  requestId: unknown,
  tabId: number | undefined,
  sender?: chrome.runtime.MessageSender
): Promise<LedgerPendingSigning> {
  if (typeof requestId !== 'string') throw new Error('Invalid Ledger request')
  const item = waiting.get(requestId)
  if (!item) {
    await chrome.storage.session.remove(storageKey(requestId))
    throw new Error('Ledger signing was interrupted. Review this action again.')
  }
  if (!ledgerCallerMatches(item.record, tabId, sender))
    throw new Error('Ledger signing tab does not match request')
  if (item.submitting) throw new Error('Ledger signing is already being submitted')
  await validate(item)
  if (waiting.get(requestId) !== item)
    throw new Error('Ledger signing was interrupted. Review this action again.')
  if (item.submitting) throw new Error('Ledger signing is already being submitted')
  return item.record
}
export async function submitLedgerSigningResponse(
  requestId: unknown,
  response: unknown,
  tabId: number | undefined,
  sender?: chrome.runtime.MessageSender
): Promise<void> {
  const record = await getLedgerSigningRequest(requestId, tabId, sender)
  const item = waiting.get(record.requestId)
  if (
    !item ||
    !response ||
    typeof response !== 'object' ||
    Array.isArray(response) ||
    JSON.stringify(response).length > 1_048_576
  )
    throw new Error('Invalid Ledger response')
  await validate(item)
  if (waiting.get(record.requestId) !== item)
    throw new Error('Ledger signing was interrupted. Review this action again.')
  if (item.submitting) throw new Error('Ledger signing is already being submitted')
  item.submitting = true
  try {
    await chrome.storage.session.remove(storageKey(record.requestId))
  } catch {
    cleanup(record.requestId)?.reject(new Error('Ledger signing state could not be cleared'))
    throw new Error('Ledger signing state could not be cleared')
  }
  try {
    await validate(item)
  } catch (error) {
    const failure = error instanceof Error ? error : new Error('Ledger signing was interrupted')
    cleanup(record.requestId)?.reject(failure)
    throw failure
  }
  const active = cleanup(record.requestId)
  if (!active) throw new Error('Ledger signing was interrupted. Review this action again.')
  // Chain clients verify the returned signature against the exact approved payload.
  active.resolve(response as LedgerDeviceSigningResponse)
  void chrome.runtime
    .sendMessage({ type: 'LEDGER_SIGNING_COMPLETED', requestId: record.requestId })
    .catch(() => {})
}
export function registerLedgerSigningTabLifecycle(): void {
  chrome.tabs.onRemoved.addListener(tabId => {
    for (const [id, item] of waiting)
      if (item.record.tabId === tabId) void cancelLedgerSigning(id, 'Ledger signing tab was closed')
  })
}
