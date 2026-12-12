import { EVM_GAS_POLICY_CHAINS, type EvmGasPolicyChain } from './policy'
import { isRecord } from './hex'
import { isPimlicoApiKey, pimlicoRpcUrl } from './upstream'

export interface SupportedTokenReport {
  readonly ok: boolean
  readonly lines: readonly string[]
}

/**
 * Compares the worker token whitelist with `pimlico_getSupportedTokens`.
 * The HTTP API does not expose that method. Extra supported tokens are reported
 * and do not fail the check; a configured token that Pimlico does not list does.
 */
export async function checkSupportedTokens(
  apiKey: string,
  fetchImpl: typeof fetch = fetch
): Promise<SupportedTokenReport> {
  if (!isPimlicoApiKey(apiKey)) {
    return { ok: false, lines: ['PIMLICO_API_KEY is invalid'] }
  }
  const lines: string[] = []
  let ok = true
  for (const chain of [...EVM_GAS_POLICY_CHAINS.mainnet, ...EVM_GAS_POLICY_CHAINS.testnet]) {
    const outcome = await readSupportedTokens(chain, apiKey, fetchImpl)
    if (!outcome.ok) {
      ok = false
      lines.push(`${chain.chainId}: ${outcome.detail}`)
      continue
    }
    const supported = new Set(outcome.tokens.map(address => address.toLowerCase()))
    const missing = chain.tokens.filter(token => !supported.has(token.address.toLowerCase()))
    const configured = new Set(chain.tokens.map(token => token.address.toLowerCase()))
    const extra = outcome.tokens.filter(address => !configured.has(address.toLowerCase()))
    if (missing.length > 0) {
      ok = false
      lines.push(`${chain.chainId}: missing ${missing.map(token => token.address).join(',')}`)
    } else {
      lines.push(`${chain.chainId}: configured tokens are supported`)
    }
    if (extra.length > 0) lines.push(`${chain.chainId}: not configured ${extra.join(',')}`)
  }
  return { ok, lines }
}

async function readSupportedTokens(
  chain: EvmGasPolicyChain,
  apiKey: string,
  fetchImpl: typeof fetch
): Promise<{ ok: true; tokens: string[] } | { ok: false; detail: string }> {
  let response: Response
  try {
    response = await fetchImpl(pimlicoRpcUrl(chain.numericChainId, apiKey), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'pimlico_getSupportedTokens',
        params: []
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000)
    })
  } catch {
    return { ok: false, detail: 'request failed' }
  }
  if (response.status !== 200) return { ok: false, detail: `upstream status ${response.status}` }
  let parsed: unknown
  try {
    parsed = await response.json()
  } catch {
    return { ok: false, detail: 'invalid upstream response' }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.result)) {
    return { ok: false, detail: 'invalid upstream response' }
  }
  const tokens: string[] = []
  for (const item of parsed.result) {
    if (
      !isRecord(item) ||
      typeof item.token !== 'string' ||
      !/^0x[0-9a-fA-F]{40}$/.test(item.token)
    ) {
      return { ok: false, detail: 'invalid upstream response' }
    }
    tokens.push(item.token)
  }
  return { ok: true, tokens }
}
