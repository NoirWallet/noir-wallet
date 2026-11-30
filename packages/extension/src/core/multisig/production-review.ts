import { ZcashRpcError, zcashNodeRpc } from '@/lib/zcash-node-rpc'
import {
  getLightdInfo,
  getLightwalletdBlockTime
} from '@/infrastructure/chains/zcash/zcash-lightwalletd-client'
import { assertPcztConsensusPolicy, reviewPreparedPczt } from './pczt-review'
import type * as WalletWasm from '@/lib/wasm-pkg/zcash_wallet_wasm'

const MIN_SYNC_PROGRESS = 0.999
const MAX_CHAIN_TIP_AGE_SECONDS = 30 * 60
const MAX_FUTURE_BLOCK_SKEW_SECONDS = 2 * 60

/** Why the independent chain query could not vouch for a tip. */
export type MultisigChainTipFailure = 'unreachable' | 'unverified' | 'unsupported'

export class MultisigChainTipError extends Error {
  constructor(
    message: string,
    readonly reason: MultisigChainTipFailure
  ) {
    super(message)
    this.name = 'MultisigChainTipError'
  }
}

export interface VerifiedMultisigChainTip {
  height: number
  consensusBranchId: number
}

export interface MultisigChainEndpoints {
  readonly nodeRpcUrl: string
  /** The lightwalletd endpoint the wallet syncs from. */
  readonly syncServerUrl: string
}

export interface ReviewedMultisigChainPolicy {
  expiryHeight: number
  consensusBranchId: number
}

export interface ProductionMultisigPaymentInput {
  accountId: number
  network: 'mainnet' | 'testnet'
  recipient: string
  expectedRecipientRaw: Uint8Array
  amountZats: string
  memo: string
  marginalFeeZats: number
  fvk: Uint8Array
  groupVerifyingKey: Uint8Array
  chainTip: VerifiedMultisigChainTip
  assertAuthorized: () => void
  /** Reports the step about to run so a failure can be attributed to it. */
  onStage?: (stage: 'build' | 'review') => void
}

interface ProductionPcztWallet {
  estimate_pczt_transfer_fee(
    accountId: number,
    recipient: string,
    amount: bigint,
    memo: Uint8Array | undefined,
    marginalFeeZats: bigint
  ): Promise<bigint>
  pczt_create(
    accountId: number,
    recipient: string,
    amount: bigint,
    memo: Uint8Array | undefined,
    marginalFeeZats: bigint
  ): Promise<{ serialize(): Uint8Array; free(): void }>
}

export async function prepareProductionMultisigPayment(
  wasm: Pick<typeof WalletWasm, 'PcztTools'>,
  wallet: ProductionPcztWallet,
  input: ProductionMultisigPaymentInput
): Promise<{
  pczt: Uint8Array
  summary: { recipient: string; amount: string; memo: string; fee: string }
  reviewedChainPolicy: ReviewedMultisigChainPolicy
}> {
  const { accountId, network, recipient, amountZats, memo, marginalFeeZats, chainTip } = input
  if (
    !Number.isSafeInteger(accountId) ||
    accountId < 0 ||
    !/^[1-9][0-9]*$/.test(amountZats) ||
    !Number.isSafeInteger(marginalFeeZats) ||
    marginalFeeZats <= 0
  )
    throw new Error('Invalid multisig PCZT preparation')
  const memoBytes = memo ? new TextEncoder().encode(memo) : undefined
  const amount = BigInt(amountZats)
  const feeRate = BigInt(marginalFeeZats)
  input.assertAuthorized()
  input.onStage?.('build')
  const maxFee = await wallet.estimate_pczt_transfer_fee(
    accountId,
    recipient,
    amount,
    memoBytes,
    feeRate
  )
  input.assertAuthorized()
  if (typeof maxFee !== 'bigint' || maxFee <= 0n || maxFee > 2_100_000_000_000_000n)
    throw new Error('Invalid multisig fee estimate')
  input.assertAuthorized()
  const built = await wallet.pczt_create(accountId, recipient, amount, memoBytes, feeRate)
  let pczt: Uint8Array | null = null
  try {
    input.assertAuthorized()
    pczt = built.serialize()
    input.onStage?.('review')
    const reviewed = reviewPreparedPczt(wasm, {
      pczt,
      fvk: input.fvk,
      groupVerifyingKey: input.groupVerifyingKey,
      network,
      chainTipHeight: chainTip.height,
      recipient,
      expectedRecipientRaw: input.expectedRecipientRaw,
      amountZats,
      memo,
      maxFeeZats: String(maxFee)
    })
    assertPcztConsensusPolicy(
      network,
      chainTip.height,
      chainTip.consensusBranchId,
      reviewed.expiryHeight
    )
    return {
      pczt,
      summary: reviewed.summary,
      reviewedChainPolicy: {
        expiryHeight: reviewed.expiryHeight,
        consensusBranchId: chainTip.consensusBranchId
      }
    }
  } catch (error) {
    pczt?.fill(0)
    throw error
  } finally {
    built.free()
  }
}

const IDENTITY_UNAVAILABLE = 'Zcash chain identity is unavailable'
const TIP_UNAVAILABLE = 'Zcash chain tip is unavailable'

function assertSupportedConsensus(
  network: 'mainnet' | 'testnet',
  height: number,
  consensusBranchId: number
): void {
  try {
    assertPcztConsensusPolicy(network, height, consensusBranchId, height + 1)
  } catch {
    throw new MultisigChainTipError('Zcash consensus policy is unsupported', 'unsupported')
  }
}

async function queryChainNode(
  rpcUrl: string,
  method: string,
  params: unknown[],
  rejected: string
): Promise<unknown> {
  try {
    return await zcashNodeRpc<unknown>(rpcUrl, method, params)
  } catch (error) {
    // A JSON-RPC error proves the node answered; any other failure never produced a reply.
    throw error instanceof ZcashRpcError
      ? new MultisigChainTipError(rejected, 'unverified')
      : new MultisigChainTipError('Zcash chain node is unreachable', 'unreachable')
  }
}

export async function getVerifiedMultisigChainTip(
  network: 'mainnet' | 'testnet',
  rpcUrl: string
): Promise<VerifiedMultisigChainTip> {
  if (!rpcUrl) throw new MultisigChainTipError(IDENTITY_UNAVAILABLE, 'unreachable')
  const raw = await queryChainNode(rpcUrl, 'getblockchaininfo', [], IDENTITY_UNAVAILABLE)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new MultisigChainTipError(IDENTITY_UNAVAILABLE, 'unverified')
  const info = raw as Record<string, unknown>
  const consensus = info.consensus
  const branch =
    consensus && typeof consensus === 'object' && !Array.isArray(consensus)
      ? (consensus as Record<string, unknown>).nextblock
      : undefined
  if (
    info.chain !== (network === 'mainnet' ? 'main' : 'test') ||
    !Number.isSafeInteger(info.blocks) ||
    Number(info.blocks) < 0 ||
    Number(info.blocks) > 0xffffffff ||
    !Number.isSafeInteger(info.headers) ||
    Number(info.headers) !== Number(info.blocks) ||
    (info.estimatedheight !== undefined &&
      (!Number.isSafeInteger(info.estimatedheight) || Number(info.estimatedheight) < 0)) ||
    typeof info.verificationprogress !== 'number' ||
    !Number.isFinite(info.verificationprogress) ||
    info.verificationprogress < MIN_SYNC_PROGRESS ||
    info.verificationprogress > 1 ||
    info.initial_block_download_complete === false ||
    typeof info.bestblockhash !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(info.bestblockhash) ||
    typeof branch !== 'string' ||
    !/^[0-9a-fA-F]{8}$/.test(branch)
  )
    throw new MultisigChainTipError(IDENTITY_UNAVAILABLE, 'unverified')
  const height = info.blocks as number
  const consensusBranchId = Number.parseInt(branch, 16)
  assertSupportedConsensus(network, height, consensusBranchId)
  const header = await queryChainNode(
    rpcUrl,
    'getblockheader',
    [info.bestblockhash],
    TIP_UNAVAILABLE
  )
  if (!header || typeof header !== 'object' || Array.isArray(header))
    throw new MultisigChainTipError(TIP_UNAVAILABLE, 'unverified')
  const block = header as Record<string, unknown>
  if (
    typeof block.hash !== 'string' ||
    block.hash.toLowerCase() !== info.bestblockhash.toLowerCase() ||
    block.height !== height
  )
    throw new MultisigChainTipError(TIP_UNAVAILABLE, 'unverified')
  assertRecentChainTip(block.time)
  return { height, consensusBranchId }
}

function assertRecentChainTip(time: unknown): void {
  const nowSeconds = Math.floor(Date.now() / 1000)
  if (
    !Number.isSafeInteger(time) ||
    Number(time) < nowSeconds - MAX_CHAIN_TIP_AGE_SECONDS ||
    Number(time) > nowSeconds + MAX_FUTURE_BLOCK_SKEW_SECONDS
  )
    throw new MultisigChainTipError(TIP_UNAVAILABLE, 'unverified')
}

async function getSyncServerMultisigChainTip(
  network: 'mainnet' | 'testnet',
  baseUrl: string
): Promise<VerifiedMultisigChainTip> {
  const unreachable = () =>
    new MultisigChainTipError('Zcash chain node is unreachable', 'unreachable')
  if (!baseUrl) throw unreachable()
  const info = await getLightdInfo(baseUrl).catch(() => {
    throw unreachable()
  })
  const { blockHeight: height, consensusBranchId: branch } = info
  if (
    info.chainName !== (network === 'mainnet' ? 'main' : 'test') ||
    height === undefined ||
    !Number.isSafeInteger(height) ||
    height > 0xffffffff ||
    branch === undefined ||
    !/^[0-9a-fA-F]{8}$/.test(branch)
  )
    throw new MultisigChainTipError(IDENTITY_UNAVAILABLE, 'unverified')
  const consensusBranchId = Number.parseInt(branch, 16)
  assertSupportedConsensus(network, height, consensusBranchId)
  assertRecentChainTip(
    await getLightwalletdBlockTime(baseUrl, height).catch(() => {
      throw new MultisigChainTipError(TIP_UNAVAILABLE, 'unverified')
    })
  )
  return { height, consensusBranchId }
}

/**
 * A full node vouches for the tip wherever one is configured. Testnet has no managed node, so
 * only there may the wallet's sync server answer instead; mainnet never falls back to it.
 */
export function readMultisigChainTip(
  network: 'mainnet' | 'testnet',
  endpoints: MultisigChainEndpoints
): Promise<VerifiedMultisigChainTip> {
  return network === 'testnet' && !endpoints.nodeRpcUrl
    ? getSyncServerMultisigChainTip(network, endpoints.syncServerUrl)
    : getVerifiedMultisigChainTip(network, endpoints.nodeRpcUrl)
}

export async function assertFreshMultisigReview(
  network: 'mainnet' | 'testnet',
  endpoints: MultisigChainEndpoints,
  reviewed: ReviewedMultisigChainPolicy
): Promise<void> {
  const tip = await readMultisigChainTip(network, endpoints)
  assertPcztConsensusPolicy(network, tip.height, reviewed.consensusBranchId, reviewed.expiryHeight)
  if (tip.consensusBranchId !== reviewed.consensusBranchId)
    throw new Error('Multisig consensus branch changed')
}
