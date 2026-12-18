import { NETWORKS } from '@/config/networks'
import { ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import { hexToBytes } from '@/lib/bytes'
import { request } from '@/lib/fetch'
import type { AccountHistoryEvidenceLoader } from '@/lib/wasm-pkg/zcash_wallet_wasm'
import type { Network } from '@/types'
import type { ZcashRecoveryRange } from './types'

const MAX_HEX_LENGTH = 2 * 2_000_000
const HASH = /^[0-9a-f]{64}$/i

export function createAccountHistoryEvidenceLoader(
  network: Network,
  range: ZcashRecoveryRange,
  signal: AbortSignal
): AccountHistoryEvidenceLoader {
  const url = NETWORKS[network].nodeRpcUrl
  let attestation: Promise<void> | undefined

  const rpc = async (method: string, params: (string | number)[], maxBytes: number) => {
    const response = await request<{
      id?: unknown
      error?: unknown
      result?: unknown
    }>(url, {
      json: { jsonrpc: '2.0', id: 1, method, params },
      purpose: 'history',
      signal,
      timeoutMs: 10_000,
      maxBytes
    })
    if (response?.id !== 1 || response.error != null || typeof response.result !== 'string') {
      throw new Error('Invalid Zcash evidence response')
    }
    return response.result
  }

  return async request => {
    signal.throwIfAborted()
    let method: string
    let selector: string
    if (
      request?.kind === 'block' &&
      Number.isSafeInteger(request.height) &&
      request.height >= range.startHeight &&
      request.height < range.endExclusive
    ) {
      method = 'getblock'
      selector = String(request.height)
    } else if (
      request?.kind === 'transaction' &&
      typeof request.txId === 'string' &&
      HASH.test(request.txId)
    ) {
      method = 'getrawtransaction'
      selector = request.txId
    } else {
      throw new Error('Invalid Zcash evidence request')
    }
    if (!url) throw new Error('Zcash evidence node is unavailable for this network')
    attestation ??= rpc('getblockhash', [0], 1024).then(hash => {
      if (
        !HASH.test(hash) ||
        `bip122:${hash.slice(0, 32).toLowerCase()}` !== ZCASH_CHAIN_IDS[network]
      ) {
        throw new Error('Zcash evidence node network mismatch')
      }
    })
    await attestation
    const hex = await rpc(method, [selector, 0], MAX_HEX_LENGTH + 1024)
    if (!hex.length || hex.length > MAX_HEX_LENGTH || hex.length % 2 || /[^0-9a-f]/i.test(hex)) {
      throw new Error('Invalid raw Zcash evidence')
    }
    return hexToBytes(hex)
  }
}
