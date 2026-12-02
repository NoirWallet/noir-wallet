import { lookupTransaction, zcashNodeRpc, type TxLookup } from '@/lib/zcash-node-rpc'
import {
  getLightwalletdBlockTime,
  getLightwalletdBlockTransactionId,
  lookupLightwalletdTransaction
} from '@/infrastructure/chains/zcash/zcash-lightwalletd-client'
import { MAX_PCZT_EXPIRY_DELTA } from './pczt-review'
import { readMultisigChainTip, type MultisigChainEndpoints } from './production-review'

/** A header time may run this far ahead of the moment its block was mined. */
const MAX_HEADER_TIME_LEAD_MS = 2 * 60 * 60_000
/** Tolerated error of the local clock that stamped the signing time. */
const LOCAL_CLOCK_ALLOWANCE_MS = 60 * 60_000
/** Blocks kept between the proven expiry and the tip, so a short reorg cannot undo the proof. */
const REORG_ALLOWANCE_BLOCKS = 10

/** No header time can prove a later block before this much time has passed since signing. */
export const SIGNED_EXPIRY_WAIT_MS = MAX_HEADER_TIME_LEAD_MS + LOCAL_CLOCK_ALLOWANCE_MS

export interface SignedExpiryChain {
  tipHeight(): Promise<number>
  /** Header time, in seconds, of the block at `height`. */
  blockTime(height: number): Promise<number>
}

export interface SignedAbsenceChain extends SignedExpiryChain {
  /** Displayed txid of a transaction mined at `height`, or null when none is reported. */
  transactionIdAt(height: number): Promise<string | null>
  lookup(txId: string): Promise<TxLookup>
}

/**
 * The signing journal does not record the expiry height, so it is bounded instead. The review
 * accepted an expiry at most MAX_PCZT_EXPIRY_DELTA + 1 above the tip it verified, and that tip
 * existed before signing ended. A block mined after signing therefore sits above that tip, and
 * when such a block lies this far below the current tip, the expiry is already behind the tip.
 */
export function signedExpiryWitnessHeight(tipHeight: number): number {
  return tipHeight - (MAX_PCZT_EXPIRY_DELTA + 1) - REORG_ALLOWANCE_BLOCKS
}

/** The tip that leaves the expiry more than REORG_ALLOWANCE_BLOCKS behind, or null if unproven. */
async function readExpiredTip(
  signedAt: number,
  now: number,
  chain: SignedExpiryChain
): Promise<number | null> {
  if (!Number.isSafeInteger(signedAt) || signedAt <= 0 || now < signedAt + SIGNED_EXPIRY_WAIT_MS)
    return null
  const tip = await chain.tipHeight()
  const height = signedExpiryWitnessHeight(tip)
  if (!Number.isSafeInteger(height) || height <= 0) return null
  const time = await chain.blockTime(height)
  return Number.isSafeInteger(time) && time * 1000 >= signedAt + SIGNED_EXPIRY_WAIT_MS ? tip : null
}

/** True only on proof: an unanswered or inconsistent chain query proves nothing. */
export async function hasSignedTransactionExpired(
  signedAt: number,
  now: number,
  chain: SignedExpiryChain
): Promise<boolean> {
  try {
    return (await readExpiredTip(signedAt, now, chain)) !== null
  } catch {
    return false
  }
}

/**
 * Proof that a submitted transaction is not on the chain and can no longer get there. Its expiry
 * must already be behind the tip, and a "not found" answer counts only after the same lookup
 * found a transaction mined above that expiry, which shows the index reaches every block the
 * transaction could be in.
 */
export async function isSignedTransactionAbsent(
  signedAt: number,
  now: number,
  txId: string,
  chain: SignedAbsenceChain
): Promise<boolean> {
  try {
    if (!/^[0-9a-f]{64}$/.test(txId)) return false
    const tip = await readExpiredTip(signedAt, now, chain)
    if (tip === null) return false
    let control: string | null = null
    for (let height = tip - REORG_ALLOWANCE_BLOCKS; height <= tip && !control; height++)
      control = await chain.transactionIdAt(height)
    if (!control || control === txId) return false
    if ((await chain.lookup(control)).status !== 'confirmed') return false
    return (await chain.lookup(txId)).status === 'notfound'
  } catch {
    return false
  }
}

/** Reads from the same source that vouches for the chain tip of a multisig review. */
export function createSignedExpiryChain(
  network: 'mainnet' | 'testnet',
  endpoints: MultisigChainEndpoints
): SignedAbsenceChain {
  const usesSyncServer = network === 'testnet' && !endpoints.nodeRpcUrl
  const readNodeBlock = async (height: number, verbosity?: number) => {
    const hash = await zcashNodeRpc<unknown>(endpoints.nodeRpcUrl, 'getblockhash', [height])
    if (typeof hash !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hash))
      throw new Error('Zcash block is unavailable')
    const block = await zcashNodeRpc<{
      hash?: unknown
      height?: unknown
      time?: unknown
      tx?: unknown
    }>(
      endpoints.nodeRpcUrl,
      verbosity === undefined ? 'getblockheader' : 'getblock',
      verbosity === undefined ? [hash] : [hash, verbosity]
    )
    if (
      typeof block?.hash !== 'string' ||
      block.hash.toLowerCase() !== hash.toLowerCase() ||
      block.height !== height
    )
      throw new Error('Zcash block is unavailable')
    return block
  }
  return {
    tipHeight: async () => (await readMultisigChainTip(network, endpoints)).height,
    blockTime: async height => {
      if (usesSyncServer) return getLightwalletdBlockTime(endpoints.syncServerUrl, height)
      const { time } = await readNodeBlock(height)
      if (!Number.isSafeInteger(time)) throw new Error('Zcash block is unavailable')
      return time as number
    },
    transactionIdAt: async height => {
      if (usesSyncServer) return getLightwalletdBlockTransactionId(endpoints.syncServerUrl, height)
      const { tx } = await readNodeBlock(height, 1)
      const first: unknown = Array.isArray(tx) ? tx[0] : undefined
      return typeof first === 'string' && /^[0-9a-f]{64}$/.test(first) ? first : null
    },
    lookup: txId =>
      usesSyncServer
        ? lookupLightwalletdTransaction(endpoints.syncServerUrl, txId)
        : lookupTransaction(endpoints.nodeRpcUrl, txId)
  }
}
