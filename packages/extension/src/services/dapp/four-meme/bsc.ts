import { findBuiltinEvmNetworkConfig } from '@/config/networks'
import {
  createConfiguredEvmRpcClient,
  type EvmBroadcastRpc,
  type EvmDAppReadRpc
} from '@/infrastructure/chains/evm'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  FOUR_MEME_BSC_ZEC,
  FOUR_MEME_BSC_ZEC_DECIMALS,
  FOUR_MEME_CHAIN_ID
} from '@/core/dapp/four-meme/origin'

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export type FourMemeBscRpc = ReturnType<typeof createConfiguredEvmRpcClient> &
  EvmBroadcastRpc &
  EvmDAppReadRpc

export function createFourMemeBscRpc(): FourMemeBscRpc {
  const network = findBuiltinEvmNetworkConfig(DEFAULT_NETWORK, FOUR_MEME_CHAIN_ID)
  if (!network) throw new Error('BNB Chain is unavailable')
  return createConfiguredEvmRpcClient(DEFAULT_NETWORK, network) as FourMemeBscRpc
}

function padAddress(address: string): string {
  return address.slice(2).toLowerCase().padStart(64, '0')
}

function formatUnits(raw: bigint, decimals: number): string {
  const padded = raw.toString().padStart(decimals + 1, '0')
  const whole = padded.slice(0, -decimals)
  const fraction = padded.slice(-decimals).replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}

/** Convert a decimal token amount into integer base units. */
export function fourMemeTokenAmountRaw(amount: string, decimals: number): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount)) {
    throw new Error('Shield amount is invalid.')
  }
  const [whole, fraction = ''] = amount.split('.')
  if (fraction.length > decimals) throw new Error('Shield amount is invalid.')
  const scale = 10n ** BigInt(decimals)
  const fractionRaw = (fraction + '0'.repeat(decimals)).slice(0, decimals)
  return BigInt(whole) * scale + BigInt(fractionRaw || '0')
}

export async function readFourMemeZecBalance(
  rpc: FourMemeBscRpc,
  address: string
): Promise<{ amount: string; raw: string; depositStatus?: string; transactionHash?: string }> {
  const raw = BigInt(await rpc.getErc20Balance(FOUR_MEME_BSC_ZEC, address))
  let transactionHash: string | undefined
  try {
    const latestHex = await rpc.requestDAppRead('eth_blockNumber', [])
    const latest = typeof latestHex === 'string' ? BigInt(latestHex) : 0n
    const fromBlock = latest > 20_000n ? latest - 20_000n : 0n
    const logs = await rpc.requestDAppRead(
      'eth_getLogs',
      [
        {
          address: FOUR_MEME_BSC_ZEC,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: 'latest',
          topics: [TRANSFER_TOPIC, null, `0x${padAddress(address)}`]
        }
      ],
      undefined,
      'history'
    )
    const latestLog = Array.isArray(logs) ? logs[logs.length - 1] : undefined
    if (
      latestLog &&
      typeof latestLog === 'object' &&
      typeof (latestLog as { transactionHash?: unknown }).transactionHash === 'string'
    ) {
      transactionHash = (latestLog as { transactionHash: string }).transactionHash.toLowerCase()
    }
  } catch {
    // Balance is still useful when the node rejects historical logs.
  }
  return Object.freeze({
    amount: formatUnits(raw, FOUR_MEME_BSC_ZEC_DECIMALS),
    raw: raw.toString(),
    ...(transactionHash ? { depositStatus: 'confirmed', transactionHash } : {})
  })
}

/** True when a ZEC deposit to the receiving address landed after the Unshield started. */
export async function hasFourMemeReceivingDepositAfter(
  rpc: FourMemeBscRpc,
  address: string,
  sinceMs: number
): Promise<boolean> {
  try {
    const latestHex = await rpc.requestDAppRead('eth_blockNumber', [])
    const latest = typeof latestHex === 'string' ? BigInt(latestHex) : 0n
    const fromBlock = latest > 20_000n ? latest - 20_000n : 0n
    const logs = await rpc.requestDAppRead(
      'eth_getLogs',
      [
        {
          address: FOUR_MEME_BSC_ZEC,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: 'latest',
          topics: [TRANSFER_TOPIC, null, `0x${padAddress(address)}`]
        }
      ],
      undefined,
      'history'
    )
    if (!Array.isArray(logs) || logs.length === 0) return false
    const latestLog = logs[logs.length - 1]
    if (
      !latestLog ||
      typeof latestLog !== 'object' ||
      typeof (latestLog as { blockNumber?: unknown }).blockNumber !== 'string'
    ) {
      return false
    }
    const block = await rpc.requestDAppRead('eth_getBlockByNumber', [
      (latestLog as { blockNumber: string }).blockNumber,
      false
    ])
    if (!block || typeof block !== 'object') return false
    const timestampHex = (block as { timestamp?: unknown }).timestamp
    if (typeof timestampHex !== 'string') return false
    const timestampMs = Number(BigInt(timestampHex) * 1000n)
    return timestampMs + 600_000 >= sinceMs
  } catch {
    return false
  }
}

export async function readFourMemeNativeBalance(
  rpc: FourMemeBscRpc,
  address: string
): Promise<bigint> {
  return BigInt(await rpc.getNativeBalance(address))
}

export async function isEmptyFourMemeAddress(
  rpc: FourMemeBscRpc,
  address: string
): Promise<boolean> {
  const zec = await readFourMemeZecBalance(rpc, address)
  if (zec.raw !== '0' || zec.transactionHash) return false
  const nonce = await rpc.getTransactionCount(address, 'latest')
  return nonce === '0x0' || nonce === '0'
}
