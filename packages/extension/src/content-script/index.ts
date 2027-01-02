/**
 * Content Script - Message bridge between page and background
 * Forwards messages from inject-provider to background service worker
 */

import { canInjectDappProvider } from '@/core/dapp/access-policy'
import { completeAddresses, readPagePayments } from '@/lib/page-payment'
import {
  DAPP_RUNTIME_METHODS,
  getOwnExtensionSenderContext,
  parseDAppRuntimeRequestMessage,
  parseNoirRuntimeEventMessage,
  type DAppRuntimeRequestMessage,
  type NoirRuntimeEventMessage
} from '@/lib/runtime-message-security'

const MAX_PAGE_TEXT = 200_000
const WHOLE_OR_SHORT_ADDRESS =
  /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{2,12}(?:\.{2,}|…)[0-9a-fA-F]{3,12})$/

/** An address or amount shown in a field, with the currency written beside it. */
function readPageField(field: HTMLInputElement | HTMLTextAreaElement): string {
  const value = field.value.trim()
  if (!field.readOnly && !/^(?:0x[0-9a-fA-F]{40}|\d[\d\s.,]*)$/.test(value)) return ''
  if (!field.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return ''
  let beside = ''
  let around = field.parentElement
  for (let level = 0; around && !beside && level < 3; level += 1) {
    const after = document.createRange()
    after.setStartAfter(field)
    after.setEndAfter(around)
    beside = after.toString().trim().slice(0, 20)
    around = around.parentElement
  }
  return `${value} ${beside}`
}

/** The page's visible text, with each address in one piece and apart from its copy button. */
function readPageText(): string {
  let text = document.body.innerText.slice(0, MAX_PAGE_TEXT)
  for (const element of document.body.querySelectorAll<HTMLElement>('*')) {
    if (element.childElementCount > 6) continue
    // Only a small element can hold nothing but an address.
    if (element.getElementsByTagName('*').length > 12) continue
    const whole = element.textContent?.replace(/\s/g, '') ?? ''
    if (!WHOLE_OR_SHORT_ADDRESS.test(whole)) continue
    const shown = element.innerText
    if (shown) text = text.replace(shown, ` ${whole} `)
  }
  const fields = document.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'input:not([type="password"]), textarea'
  )
  text = [text, ...[...fields].map(readPageField)].join('\n')
  return completeAddresses(text, () => document.body.innerHTML)
}

const RATE_LIMIT = { maxPerSecond: 10, burstCapacity: 20 }
let tokenBucket = RATE_LIMIT.burstCapacity
let lastRefill = Date.now()
const EVM_CONNECTION_READ_LIMIT = { maxPerSecond: 30, burstCapacity: 60 }
const EVM_CONNECTION_READ_METHODS = new Set([
  'eth_accounts',
  'eth_chainId',
  'net_version',
  'wallet_getPermissions'
])
let evmConnectionReadTokens = EVM_CONNECTION_READ_LIMIT.burstCapacity
let lastEvmConnectionReadRefill = Date.now()

function consumeToken(chainId: string, method: string): boolean {
  const now = Date.now()
  if (chainId === 'evm' && EVM_CONNECTION_READ_METHODS.has(method)) {
    const elapsed = (now - lastEvmConnectionReadRefill) / 1000
    evmConnectionReadTokens = Math.min(
      EVM_CONNECTION_READ_LIMIT.burstCapacity,
      evmConnectionReadTokens + elapsed * EVM_CONNECTION_READ_LIMIT.maxPerSecond
    )
    lastEvmConnectionReadRefill = now
    if (evmConnectionReadTokens < 1) return false
    evmConnectionReadTokens -= 1
    return true
  }
  const elapsed = (now - lastRefill) / 1000
  tokenBucket = Math.min(RATE_LIMIT.burstCapacity, tokenBucket + elapsed * RATE_LIMIT.maxPerSecond)
  lastRefill = now
  if (tokenBucket < 1) return false
  tokenBucket -= 1
  return true
}

const ALLOWED_METHODS = new Set<string>(DAPP_RUNTIME_METHODS)
let pageGeneration = 0
let lastHiddenAt = 0
let active = true
const documentPorts = new Set<chrome.runtime.Port>()
const pendingEventIds = new Set<string>()
window.addEventListener('pagehide', () => {
  active = false
  pageGeneration++
  lastHiddenAt = Date.now()
  for (const port of documentPorts) port.disconnect()
  documentPorts.clear()
  pendingEventIds.clear()
})
window.addEventListener('pageshow', () => {
  active = true
})
const EVM_PROVIDER_ENABLED = __ENABLED_CHAIN_FEATURE_FLAGS__.includes('chain.evm')
const BITCOIN_PROVIDER_ENABLED = __ENABLED_CHAIN_FEATURE_FLAGS__.includes('chain.bitcoin')
const SOLANA_PROVIDER_ENABLED = __ENABLED_CHAIN_FEATURE_FLAGS__.includes('chain.solana')
const NEAR_PROVIDER_ENABLED = __ENABLED_CHAIN_FEATURE_FLAGS__.includes('chain.near')

const BACKGROUND_RESPONSE_ERROR =
  'No response from Noir Wallet background. Reload the page and try again.'
const CONNECTION_METHODS = new Set([
  'zcash_requestAccounts',
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'connect',
  'requestAccounts',
  'wallet_createSession'
])

interface DAppRuntimeResponse {
  requestId: string
  result?: unknown
  error?: string | { readonly code: number; readonly message: string }
}

function parseProviderError(
  value: unknown
): string | { readonly code: number; readonly message: string } | null {
  if (typeof value === 'string' && value.length > 0 && value.length <= 4_096) return value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).length !== 2 ||
    !Number.isSafeInteger(record.code) ||
    typeof record.message !== 'string' ||
    record.message.length === 0 ||
    record.message.length > 4_096
  ) {
    return null
  }
  return Object.freeze({ code: record.code as number, message: record.message })
}

function parseDAppRuntimeResponse(
  response: unknown,
  expectedRequestId: string
): DAppRuntimeResponse | null {
  if (!response || typeof response !== 'object') return null

  const record = response as Record<string, unknown>
  if (record.requestId !== expectedRequestId) return null

  const error = parseProviderError(record.error)
  if (error) {
    return { requestId: expectedRequestId, error }
  }

  if (Object.prototype.hasOwnProperty.call(record, 'result')) {
    return { requestId: expectedRequestId, result: record.result }
  }

  return null
}

function getErrorMessage(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message
  }
  return String(error)
}

function resolveDocumentFaviconUrl(): string | undefined {
  if (typeof document === 'undefined') return undefined
  const favicon = document.querySelector<HTMLLinkElement>('link[rel~="icon"][href]')?.href
  if (!favicon) return undefined
  if (favicon.startsWith('data:image/')) {
    return favicon.length <= 128 * 1024 ? favicon : undefined
  }
  try {
    const parsed = new URL(favicon)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
    return parsed.href.length <= 4_096 ? parsed.href : undefined
  } catch {
    return undefined
  }
}

async function sendDAppRequestToBackground(
  message: DAppRuntimeRequestMessage
): Promise<DAppRuntimeResponse> {
  const {
    requestId,
    request: { method }
  } = message
  const response = parseDAppRuntimeResponse(await chrome.runtime.sendMessage(message), requestId)
  if (response) return response

  console.warn('[Content Script] Empty or invalid dApp response:', { method, requestId })
  throw new Error(BACKGROUND_RESPONSE_ERROR)
}

function setupMessageBridge() {
  window.addEventListener('message', async event => {
    if (!active || event.source !== window) return
    if (event.data?.target !== 'noir-content-script') return
    if (
      EVM_PROVIDER_ENABLED &&
      (event.data.type === 'NOIR_EVM_WALLET_CONFIG' || event.data.type === 'NOIR_EVM_WALLET_CHOICE')
    ) {
      const { requestId, type, wallets } = event.data
      if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) return
      if (!consumeToken('evm', 'wallet_choice')) return
      try {
        const response: unknown = await chrome.runtime.sendMessage(
          type === 'NOIR_EVM_WALLET_CONFIG'
            ? { type: 'GET_EVM_WALLET_PREFERENCE' }
            : { type: 'REQUEST_EVM_WALLET_CHOICE', wallets }
        )
        window.postMessage(
          { target: 'noir-evm-wallet-router', requestId, response },
          window.location.origin
        )
      } catch {
        window.postMessage(
          {
            target: 'noir-evm-wallet-router',
            requestId,
            response: {
              error: 'Wallet selection is unavailable. Reload the website and try again.'
            }
          },
          window.location.origin
        )
      }
      return
    }
    if (event.data?.type !== 'NOIR_REQUEST') return

    const { requestId, chainId, payload } = event.data

    if (chainId === 'evm' && !EVM_PROVIDER_ENABLED) {
      window.postMessage(
        {
          target: 'noir-provider',
          requestId,
          error: { code: 4200, message: 'The EVM provider is unavailable in this wallet build.' }
        },
        window.location.origin
      )
      return
    }

    if (chainId === 'bitcoin' && !BITCOIN_PROVIDER_ENABLED) {
      window.postMessage(
        {
          target: 'noir-provider',
          requestId,
          error: {
            code: 4200,
            message: 'The Bitcoin provider is unavailable in this wallet build.'
          }
        },
        window.location.origin
      )
      return
    }

    if (
      (chainId === 'solana' && !SOLANA_PROVIDER_ENABLED) ||
      (chainId === 'near' && !NEAR_PROVIDER_ENABLED)
    ) {
      const chainName = chainId === 'solana' ? 'Solana' : 'NEAR'
      window.postMessage(
        {
          target: 'noir-provider',
          requestId,
          error: {
            code: 4200,
            message: `The ${chainName} provider is unavailable in this wallet build.`
          }
        },
        window.location.origin
      )
      return
    }

    if (
      typeof requestId !== 'string' ||
      requestId.length === 0 ||
      requestId.length > 128 ||
      !payload ||
      typeof payload.method !== 'string' ||
      !ALLOWED_METHODS.has(payload.method)
    ) {
      window.postMessage(
        {
          target: 'noir-provider',
          requestId,
          error:
            (chainId === 'evm' ||
              chainId === 'bitcoin' ||
              chainId === 'solana' ||
              chainId === 'near') &&
            typeof payload?.method === 'string'
              ? {
                  code: 4200,
                  message: `The requested ${chainId === 'evm' ? 'EVM' : chainId === 'bitcoin' ? 'Bitcoin' : chainId === 'solana' ? 'Solana' : 'NEAR'} method is not supported.`
                }
              : chainId === 'shield' && typeof payload?.method === 'string'
                ? { code: 4200, message: 'The requested Shield method is not supported.' }
                : 'Invalid or unsupported method'
        },
        window.location.origin
      )
      return
    }

    let requestMessage
    try {
      const faviconUrl = CONNECTION_METHODS.has(payload.method)
        ? resolveDocumentFaviconUrl()
        : undefined
      requestMessage = parseDAppRuntimeRequestMessage({
        type: 'DAPP_REQUEST',
        requestId,
        chainId,
        ...(faviconUrl === undefined ? {} : { siteMetadata: { faviconUrl } }),
        request: payload
      })
    } catch {
      window.postMessage(
        { target: 'noir-provider', requestId, error: 'Invalid request params' },
        window.location.origin
      )
      return
    }

    if (!consumeToken(chainId, payload.method)) {
      window.postMessage(
        { target: 'noir-provider', requestId, error: 'Rate limit exceeded' },
        window.location.origin
      )
      return
    }

    const requestPageGeneration = pageGeneration
    const requestOrigin = window.location.origin
    try {
      const response = await sendDAppRequestToBackground(requestMessage)
      if (requestPageGeneration !== pageGeneration) return

      window.postMessage(
        response.error
          ? {
              target: 'noir-provider',
              requestId,
              error: response.error
            }
          : {
              target: 'noir-provider',
              requestId,
              result: response.result
            },
        requestOrigin
      )
    } catch (error: unknown) {
      if (requestPageGeneration !== pageGeneration) return
      window.postMessage(
        {
          target: 'noir-provider',
          requestId,
          error: getErrorMessage(error)
        },
        window.location.origin
      )
    }
  })
}

function postProviderEvent(message: unknown) {
  let runtimeEvent: NoirRuntimeEventMessage
  try {
    runtimeEvent = parseNoirRuntimeEventMessage(message)
  } catch {
    return
  }
  window.postMessage({ target: 'noir-provider', ...runtimeEvent }, window.location.origin)
}

function installBridge() {
  if (!canInjectDappProvider(window)) return
  const embedded = window.top !== window
  if (embedded) {
    chrome.runtime.onConnect.addListener(port => {
      if (
        port.name !== 'noir-dapp-document' ||
        !port.sender ||
        getOwnExtensionSenderContext(port.sender, chrome.runtime.id) !== 'service-worker'
      )
        return
      if (!active) {
        port.disconnect()
        return
      }
      documentPorts.add(port)
      port.onDisconnect.addListener(() => documentPorts.delete(port))
    })
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!active || getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker')
      return
    if (message?.type === 'NOIR_FRAME_REQUEST' && !embedded) {
      respond(consumeToken(message.chainId, message.method) ? window.location.origin : null)
      return
    }
    if (message?.type === 'NOIR_PAGE_PAYMENT' && !embedded) {
      respond(readPagePayments(readPageText()))
      return
    }
    if (message?.type === 'NOIR_PAGE_CHECK') {
      // A page that was left and restored since then dropped its requests.
      respond(typeof message.since === 'number' && message.since > lastHiddenAt)
      return
    }
    if (message?.type === 'NOIR_DOCUMENT_CHECK' && embedded) {
      respond(window.location.ancestorOrigins[0])
      return
    }
    if (typeof message?.id !== 'string') return
    if (message.type === 'NOIR_DOCUMENT_EVENT' && pendingEventIds.delete(message.id)) {
      postProviderEvent(message.event)
      respond(null)
      return
    }
    if (message.type !== 'NOIR_EVENT_READY') return
    pendingEventIds.add(message.id)
    void chrome.runtime
      .sendMessage({ type: 'DAPP_REGISTER_EVENT_DOCUMENT', id: message.id })
      .catch(() => {})
      .finally(() => pendingEventIds.delete(message.id))
  })

  setupMessageBridge()
  window.addEventListener('noirwallet#requestBridgeReady', () => {
    window.dispatchEvent(new Event('noirwallet#bridgeReady'))
  })
  window.dispatchEvent(new Event('noirwallet#bridgeReady'))
}

installBridge()
