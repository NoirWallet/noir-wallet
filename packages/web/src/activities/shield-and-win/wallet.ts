import { isTransparentZcashAddress, utf8ToHex } from './claim'
import { installedWallet, type NoirEthereumProvider } from '../shared/wallet'

const MISSING_TRANSPARENT_ADDRESS = 'Noir Wallet did not return a transparent address.'
const NO_ZCASH_ACCOUNT = 'No authorized Zcash account available'

export function detectZcashProvider(): NoirEthereumProvider | null {
  const provider = installedWallet()?.zcash
  if (typeof provider?.request !== 'function') return null
  return provider
}

/**
 * Read a transparent address only when this site is already authorized.
 * A missing provider result and an unusable address both stay quiet.
 */
export async function readConnectedTransparentAddress(
  provider: NoirEthereumProvider
): Promise<string | null> {
  const silent = transparentFrom(await provider.request({ method: 'zcash_getAccounts' }))
  return silent.status === 'ok' ? silent.address : null
}

/** Ask the wallet for a transparent payout address. Does not fall back to a prompt retry. */
export async function connectTransparentAddress(provider: NoirEthereumProvider): Promise<string> {
  const connected = transparentFrom(await provider.request({ method: 'zcash_requestAccounts' }))
  if (connected.status === 'ok') return connected.address
  throw new Error(MISSING_TRANSPARENT_ADDRESS)
}

export async function disconnectZcash(provider: NoirEthereumProvider): Promise<void> {
  await provider.request({ method: 'zcash_disconnect', params: [] })
}

/** True when the active account cannot provide a Zcash transparent address. */
export function isUnsupportedZcashAccount(error: unknown): boolean {
  const message = readMessage(error)
  return message === NO_ZCASH_ACCOUNT || message === MISSING_TRANSPARENT_ADDRESS
}

export async function signClaim(
  provider: NoirEthereumProvider,
  address: string,
  message: string
): Promise<string> {
  const signature = await provider.request({
    method: 'personal_sign',
    params: [utf8ToHex(message), address]
  })
  if (typeof signature !== 'string' || signature.length === 0 || signature.length > 256) {
    throw new Error('Noir Wallet did not return a signature.')
  }
  return signature
}

type TransparentRead =
  | { readonly status: 'missing' }
  | { readonly status: 'invalid' }
  | { readonly status: 'ok'; readonly address: string }

function transparentFrom(value: unknown): TransparentRead {
  if (typeof value !== 'object' || value === null || !('transparent' in value)) {
    return { status: 'missing' }
  }
  const transparent = value.transparent
  if (typeof transparent !== 'string') return { status: 'missing' }
  const address = transparent.trim()
  if (!isTransparentZcashAddress(address)) return { status: 'invalid' }
  return { status: 'ok', address }
}

function readMessage(error: unknown): string | null {
  if (typeof error === 'string') return error.length > 0 ? error : null
  if (typeof error !== 'object' || error === null || !('message' in error)) return null
  return typeof error.message === 'string' && error.message.length > 0 ? error.message : null
}
