import { confirmLedgerEvmIncognitoAccounts } from '@/lib/ledger/evm'
import { checkLedgerNearIncognito } from '@/lib/ledger/near'

async function send(message: Record<string, unknown>, fallback: string) {
  const response: unknown = await chrome.runtime.sendMessage(message)
  if (!response || typeof response !== 'object') throw new Error(fallback)
  const error = Reflect.get(response, 'error')
  if (typeof error === 'string') throw new Error(error)
  return Reflect.get(response, 'result') as unknown
}

export async function loadLedgerIncognitoView(requestId: string) {
  const unavailable = 'Ledger Incognito request unavailable'
  const view = await send({ type: 'GET_LEDGER_INCOGNITO_REQUEST', requestId }, unavailable)
  if (!view || typeof view !== 'object') throw new Error(unavailable)
  const {
    kind,
    chain,
    publicPath,
    publicAddress,
    incognitoPath,
    expiresAt,
    nonce,
    chainId,
    publicKey,
    accountIndex
  } = view as Record<string, unknown>
  if (
    kind !== 'ledger' ||
    typeof publicPath !== 'string' ||
    typeof publicAddress !== 'string' ||
    typeof incognitoPath !== 'string' ||
    typeof expiresAt !== 'number'
  )
    throw new Error(unavailable)
  const common = { requestId, publicPath, publicAddress, incognitoPath, expiresAt }
  if (chain !== 'near') return { ...common, chain: 'evm' } as const
  if (
    typeof nonce !== 'string' ||
    (chainId !== 'near:mainnet' && chainId !== 'near:testnet') ||
    typeof publicKey !== 'string' ||
    typeof accountIndex !== 'number'
  )
    throw new Error(unavailable)
  return { ...common, chain, nonce, chainId, publicKey, accountIndex } as const
}

export type LedgerIncognitoView = Awaited<ReturnType<typeof loadLedgerIncognitoView>>

export async function confirmLedgerIncognito(
  view: LedgerIncognitoView,
  options: Parameters<typeof checkLedgerNearIncognito>[1],
  progress: Parameters<typeof checkLedgerNearIncognito>[2] = () => {}
) {
  if (view.chain === 'evm') {
    const accounts = await confirmLedgerEvmIncognitoAccounts(view, options)
    return { kind: 'ledger', ...accounts } as const
  }
  const { chain, nonce, chainId, publicPath, publicAddress, publicKey, accountIndex } = view
  const verified = await checkLedgerNearIncognito(
    { kind: 'ledger', chain, nonce, chainId, publicPath, publicAddress, publicKey, accountIndex },
    options,
    progress
  )
  return { kind: 'ledger', verified } as const
}

export async function submitLedgerIncognitoResponse(
  requestId: string,
  response: Awaited<ReturnType<typeof confirmLedgerIncognito>>
) {
  await send(
    { type: 'SUBMIT_LEDGER_INCOGNITO_RESPONSE', requestId, response },
    'Ledger Incognito confirmation failed'
  )
}

export function cancelLedgerIncognito(requestId: string) {
  return chrome.runtime
    .sendMessage({ type: 'CANCEL_LEDGER_INCOGNITO_REQUEST', requestId })
    .catch(() => {})
}
