import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { request } from '@/lib/fetch'
import {
  FOUR_MEME_MCA_RPC_FALLBACKS,
  fourMemeMcaAccountManager,
  fourMemeNearRpcUrl
} from './config'

const MCA_FEE_TOKEN_ID = 'zec.omft.near'
const MCA_PAYMENT_BUFFER_NUMERATOR = 105n
const MCA_PAYMENT_BUFFER_DENOMINATOR = 100n

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function mcaRpcUrls(): readonly string[] {
  return Object.freeze([...new Set([fourMemeNearRpcUrl(), ...FOUR_MEME_MCA_RPC_FALLBACKS])])
}

async function mcaView(methodName: string, args: unknown): Promise<unknown> {
  const body = {
    jsonrpc: '2.0',
    id: 'four-meme-mca',
    method: 'query',
    params: {
      request_type: 'call_function',
      finality: 'final',
      account_id: fourMemeMcaAccountManager(),
      method_name: methodName,
      args_base64: btoa(JSON.stringify(args))
    }
  }
  let lastError: unknown
  for (const url of mcaRpcUrls()) {
    try {
      const payload = asRecord(await request(url, { json: body, errorDetails: false }))
      const result = asRecord(payload?.result)
      const bytes = result?.result
      if (!Array.isArray(bytes)) {
        lastError = new Error('MCA Account Manager query failed')
        continue
      }
      return JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes as number[])))
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('MCA RPC request failed.')
}

/** Look up the receiving-address MCA on the configured Account Manager. */
export async function readFourMemeMcaAccountId(identityKey: string): Promise<string | null> {
  const address = identityKey.trim().toLowerCase()
  if (!/^0x[0-9a-f]{40}$/.test(address)) {
    throw new ShieldProviderError(-32602, 'four.meme receiving address is invalid.')
  }
  const result = await mcaView('get_mca_by_wallet', {
    wallet: { EVM: address.replace(/^0x/i, '') }
  })
  if (result === null || result === '') return null
  const manager = fourMemeMcaAccountManager()
  if (
    typeof result !== 'string' ||
    !(result === manager || result.endsWith(`.${manager}`)) ||
    !/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(result) ||
    result.length > 64
  ) {
    throw new ShieldProviderError(4900, 'MCA account is unavailable.')
  }
  return result
}

/** Read the MCA creation fee in NEAR ZEC base units. */
export async function readFourMemeMcaCreateFee(): Promise<string> {
  const result = await mcaView('get_create_mca_fee', { token_id: MCA_FEE_TOKEN_ID })
  if (typeof result !== 'string' || !/^\d+$/.test(result)) {
    throw new ShieldProviderError(4900, 'MCA creation fee is unavailable.')
  }
  return result
}

/** Token amount equal to 0.1 NEAR, used as the dApp registration cost. */
export async function readFourMemeMcaNearValue(): Promise<string> {
  const result = await mcaView('get_near_value', { token_id: MCA_FEE_TOKEN_ID })
  if (typeof result !== 'string' || !/^\d+$/.test(result)) {
    throw new ShieldProviderError(4900, 'MCA creation fee is unavailable.')
  }
  return result
}

/** Account creation plus dApp registration, with the lending SDK's 5% buffer. */
export function fourMemeMcaPaymentRaw(createFee: string, nearValue: string): string {
  if (!/^\d+$/.test(createFee) || !/^\d+$/.test(nearValue)) {
    throw new ShieldProviderError(4900, 'MCA creation fee is unavailable.')
  }
  const base = BigInt(createFee) + BigInt(nearValue) / 10n
  return ((base * MCA_PAYMENT_BUFFER_NUMERATOR) / MCA_PAYMENT_BUFFER_DENOMINATOR).toString()
}
