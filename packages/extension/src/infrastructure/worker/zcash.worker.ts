import {
  findWasmAccountIdByHdIndex,
  mapWasmAccountIdsByHdIndex
} from '@/core/worker/account-resolution'
import { signNoirIdentityMessage, noirIdentityMessage } from '@/core/worker/noir-identity-signing'
/**
 * Zcash Web Worker
 *
 * Runs in a separate thread to handle heavy WASM operations.
 */

import { workerTransport } from './wasm-worker-runtime-setup'
import { routedLightwalletdLimits } from '@/core/transport/route-policy'

self.addEventListener('error', e => e.preventDefault())
self.addEventListener('unhandledrejection', e => e.preventDefault())

import init, {
  initThreadPool,
  generate_mnemonic,
  validate_mnemonic,
  mnemonic_to_seed,
  mnemonic_to_addresses,
  mnemonic_to_bonsai_address,
  WebWallet,
  Pczt,
  mnemonic_to_spending_key,
  mnemonic_to_seed_fingerprint,
  UnifiedFullViewingKey,
  parse_unified_address,
  sign_message_with_transparent
} from '../../lib/wasm-pkg/zcash_wallet_wasm'
import { loadPinnedZcashWasmBinary } from '@/infrastructure/zcash/pinned-wasm'

import type {
  RPCMethod,
  RPCRequest,
  RPCResponse,
  RPCSchema,
  HardwarePcztPair,
  LedgerPcztSignatures,
  ZcashCredentialCapsule
} from '@/core/worker/types'
import type { TransparentHistorySliceResult } from '../../lib/wasm-pkg/zcash_wallet_wasm'
import type { Network } from '../../types'
import { bytesToBase64, base64ToBytes, hexToBytes } from '../../lib/bytes'
import {
  mapWasmAccountBalanceToZcashBalance,
  zeroZcashBalance
} from '@/core/wallet/balance-summary'
import { isZcashAccountIndex } from '@/core/wallet/account-index'
import { mapWasmAccountAddresses } from '@/core/zcash/account-addresses'
import { deriveZcashViewingKeyIdentities } from '../keyring/zcash-viewing-key'
import { assertTransparentFundsSpendable } from '@/core/wallet/transparent-spend-preflight'
import { formatBaseUnitDecimalAmount } from '../../lib/number-format'
import { DEFAULT_EXPIRY_DELTA_BLOCKS } from '../../config/fee'
import { BROADCAST_POLICY } from '../../config/rpc-endpoints'
import { lightwalletd } from '../chains/zcash/lightwalletd-client'
import { withFetchBatchTimeout } from '@/lib/fetch'
import { FeeQuoteRegistry } from '@/core/zcash/fee-quotes'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { supportsBonsaiDiscovery } from '@/core/zcash/bonsai'
import { estimateNativeTransferMaximum, quoteNativeTransferMaximum } from '@/core/zcash/nu8-payment'
import {
  assertZcashTransferFunding,
  requireTransferFundingSource,
  zcashTransferOutputAddress
} from '@/core/zcash/address'
import {
  assertBonsaiExpiryReady,
  resolveOneClickExpiryDeltaBlocks
} from '@/core/zcash/transaction-expiry'
import { SIGNING_ACCOUNT_INDEX, WALLET_CONFIG, ZEC_DECIMALS } from '../../config/wallet'
import { runWithCommitmentTreeRecovery } from '@/core/worker/commitment-tree-recovery'
import { getSafeNewWalletBirthdayHeight } from '@/core/wallet/birthday-height'
import { createBirthdayIdentity } from './birthday-identity'
import {
  isTransactionSubmissionUnknown,
  isWasmTransferQuoteId,
  isZcashPreBroadcastError,
  parseTransferEstimate,
  parseTransferResult,
  type TransferResult,
  ZcashFeeQuoteExpiredError,
  ZcashSyncRequiredError
} from '@/core/zcash/transfer-result'
import { encodeWorkerRpcError } from '@/core/worker/rpc-errors'
import { TimeoutError } from '../../lib/async-utils'
import { getJournalManifest, saveWalletDb } from '../../lib/indexed-db'
import { proveHardwarePczt, toHardwarePcztError } from '../keyring/hardware-pczt'
import { parseZeroIndexerRuntimeOptions, type ZeroIndexerOptions } from '@/core/zcash/zero-indexer'
import { installWorkerLogForwarding, logDebugTiming, traceDebugStage } from '../../lib/logger'
import { getVotingErrorCode } from '../../core/zcash/voting'
import { assertRheaSwapSubmissionDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import { getBonsaiSigningAddress, signBonsaiMessage } from '@/core/worker/bonsai-message'
import { CONCURRENT_WALLET_READS, WalletOperationQueue } from '@/core/worker/wallet-operation-queue'
import { MempoolObserver, type MempoolSubscription } from './mempool-observer'
import {
  createZcashVotingRuntime,
  isVotingWorkerRequest,
  type VotingWorkerStage
} from './zcash-voting-runtime'

/**
 * Prepare a freshly-created PCZT for hardware signing.
 *
 * The signer only needs spend randomizers, values, recipients and derivation
 * paths, so `redact_for_signer()` strips the Orchard spend witnesses and the
 * `zcash_client_backend` proprietary metadata, mirroring what Zashi/Zodl send
 * and roughly halving the serialized size. The wallet keeps `full` (with
 * witnesses) and merges the device's signed redacted copy via `combine` after
 * signing.
 */
function serializeForSigner(pczt: Pczt): HardwarePcztPair {
  const full = bytesToBase64(pczt.serialize())
  const redactedPczt = pczt.redact_for_signer()
  try {
    return { full, redacted: bytesToBase64(redactedPczt.serialize()) }
  } finally {
    redactedPczt.free()
  }
}

function getLedgerDisplayAddress(walletId: string, recipient: string): string {
  try {
    // The device reconstructs the Orchard single-receiver address from a UA.
    return parse_unified_address(getWalletNet(walletId), recipient).orchard || recipient
  } catch {
    return recipient
  }
}

function encodeLedgerWireValue(value: unknown): unknown {
  if (typeof value === 'bigint') return { __ledgerBigInt: value.toString() }
  if (value instanceof Uint8Array) return { __ledgerBytes: bytesToBase64(value) }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([key, entry]) => [String(key), encodeLedgerWireValue(entry)])
    )
  }
  if (Array.isArray(value)) return value.map(encodeLedgerWireValue)
  if (value && typeof value === 'object') {
    const keys = new Set<string>()
    let current: object | null = value
    while (current && current !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(current)) {
        if (key === 'constructor' || key === '__destroy_into_raw' || key === 'free') continue
        const descriptor = Object.getOwnPropertyDescriptor(current, key)
        if (descriptor && (descriptor.get || typeof descriptor.value !== 'function')) keys.add(key)
      }
      current = Object.getPrototypeOf(current)
    }
    return Object.fromEntries(
      [...keys].map(key => [key, encodeLedgerWireValue((value as Record<string, unknown>)[key])])
    )
  }
  return value
}

function decodeLedgerSignatures(signatures: LedgerPcztSignatures) {
  return {
    orchard: signatures.orchard.map(({ spendAuthSig }) => ({
      spendAuthSig: base64ToBytes(spendAuthSig)
    })),
    transparentInputSigs: signatures.transparentInputSigs.map(base64ToBytes),
    ironwood: signatures.ironwood.map(({ spendAuthSig }) => ({
      spendAuthSig: base64ToBytes(spendAuthSig)
    }))
  }
}

interface PcztJson {
  sapling?: { spends?: unknown[] }
}

async function findAccountIdByHdIndex(
  walletId: string,
  w: WebWallet,
  accountIndex: number
): Promise<number | null> {
  const summary = await getSummaryOrCached(walletId)
  const accountId = await findWasmAccountIdByHdIndex(summary?.account_balances, accountIndex, id =>
    w.get_account_hd_index(id)
  )
  if (accountId !== null) wallets.get(walletId)?.accountIdsByHdIndex.set(accountIndex, accountId)
  return accountId
}

async function resolveRequestedAccountId(
  walletId: string,
  wallet: WebWallet,
  accountId?: number,
  accountIndex?: number
): Promise<number> {
  const resolved =
    accountIndex === undefined
      ? accountId
      : await findAccountIdByHdIndex(walletId, wallet, accountIndex)
  if (typeof resolved !== 'number' || !Number.isSafeInteger(resolved) || resolved < 0) {
    throw new Error('Requested account is not initialized')
  }
  return resolved
}

function signMessageWithTransparent(
  walletNetwork: 'main' | 'test',
  seedPhrase: string,
  accountIndex: number,
  message: string,
  addressIndex?: number
) {
  const usk = mnemonic_to_spending_key(walletNetwork, seedPhrase, '', accountIndex)
  try {
    return sign_message_with_transparent(walletNetwork, usk, message, addressIndex ?? undefined)
  } finally {
    try {
      usk.free()
    } catch {
      /* already freed */
    }
  }
}

// Setup WASM context
let isWasmInitialized = false

interface WalletEntry {
  instance: WebWallet
  accountIdsByHdIndex: Map<number, number>
  // Instances created without a db snapshot have zero accounts until
  // create_account succeeds. Such a blank shell must never shadow a persisted
  // snapshot on init (reset/init race) nor be serialized over a good snapshot:
  // replaying journal entries into it creates a "chain state without accounts"
  // db that panics get_wallet_summary (birthday expect in zcash_client_memory).
  blank: boolean
  // WASM get_wallet_summary panics (upstream scan_progress unwrap in
  // zcash_client_memory wallet_read.rs) when called after a journal replay that
  // leaves chain_tip > fully_scanned while subtree roots were never refreshed
  // for this WebWallet instance. Once prepare_sync_batch / sync / sync_next_batch
  // succeeds, subtree roots are populated and replay can no longer create the
  // panic window, so the gate only closes for replays on a "cold" instance
  // (fresh from snapshot, no sync op yet) and reopens on the first sync op.
  subtreeRoots: 'cold' | 'replayed' | 'fresh'
  chainReady: boolean
  network: Network
  lightwalletdUrl: string
  lightwalletdFallbackUrls: readonly string[]
  compactBlockCdnUrl: string | null
  zeroIndexerOptions: ZeroIndexerOptions | null
}

const wallets = new Map<string, WalletEntry>()
const feeQuotes = new FeeQuoteRegistry()

function getWalletEntry(walletId: string) {
  const entry = wallets.get(walletId)
  if (!entry) throw new Error(`Wallet not initialized: ${walletId}`)
  return entry
}

function feeQuoteContext(walletId: string, accountId: number) {
  const entry = wallets.get(walletId)
  if (!entry) throw new Error('Wallet is not initialized')
  const { network, lightwalletdUrl: rpcUrl, lightwalletdFallbackUrls } = entry
  return { walletId, accountId, network, rpcUrl, lightwalletdFallbackUrls }
}

function getFeeQuote(walletId: string, accountId: number) {
  const context = feeQuoteContext(walletId, accountId)
  return feeQuotes.get(context, () =>
    withFetchBatchTimeout(5_000, signal =>
      lightwalletd({ ...context, id: context.network }, { signal }).getStandardMarginalFee()
    )
  )
}

function approvedFee(walletId: string, accountId: number, marginalFeeZats = 0, id?: string) {
  const feeQuote = feeQuotes.validate(feeQuoteContext(walletId, accountId), id, marginalFeeZats)
  return { feeQuote, marginalFeeZats }
}

async function estimateFeeSelection(
  walletId: string,
  accountId: number,
  rate?: number,
  id?: string
) {
  if (id !== undefined || rate !== undefined) return approvedFee(walletId, accountId, rate, id)
  const feeQuote = await getFeeQuote(walletId, accountId)
  return {
    feeQuote,
    marginalFeeZats: marginalFeeForTier('standard', feeQuote.standardMarginalFeeZats)
  }
}
const latestZeroIndexerOptions = new Map<string, ZeroIndexerOptions | null>()
const walletOperationQueue = new WalletOperationQueue()
const activeSyncBatches = new Map<string, { batchId: string; controller: AbortController }>()
const bonsaiReceiveProbes = new Map<
  string,
  {
    requestId: string
    globalUnlockEpoch: string
    controller: AbortController
    work: Promise<unknown>
  }
>()
const transparentHistorySlices = new Map<
  string,
  { sliceId: string; controller: AbortController; work?: Promise<TransparentHistorySliceResult> }
>()

async function stopTransparentHistory(walletId: string): Promise<void> {
  const slice = transparentHistorySlices.get(walletId)
  slice?.controller.abort()
  await slice?.work?.catch(() => {})
}

const TRANSPARENT_HISTORY_SLICE_MS = 5_000
const TRANSPARENT_HISTORY_EXECUTION_SLICES = 3

async function serializeWalletSnapshot(walletId: string, wallet: WebWallet): Promise<Uint8Array[]> {
  if (wallets.get(walletId)?.blank) {
    throw new Error(
      `Refusing to serialize wallet ${walletId}: instance has no accounts and would overwrite a good snapshot`
    )
  }
  try {
    const chunks: Uint8Array[] = []
    await wallet.db_to_bytes_chunked((chunk: Uint8Array) => chunks.push(chunk))
    return chunks
  } catch {
    return [await wallet.db_to_bytes()]
  }
}

async function prepareTransparentHistory(walletId: string, wallet: WebWallet) {
  await stopTransparentHistory(walletId)
  const network = getWalletNet(walletId) === 'main' ? 'mainnet' : 'testnet'
  const journal = await getJournalManifest(network, walletId, true)
  if (journal && journal.nextSeq > (journal.baseSnapshotSeq ?? 0)) {
    throw new ZcashSyncRequiredError()
  }
  const signal = AbortSignal.timeout(
    TRANSPARENT_HISTORY_SLICE_MS * TRANSPARENT_HISTORY_EXECUTION_SLICES
  )
  for (let slices = 0; slices < TRANSPARENT_HISTORY_EXECUTION_SLICES && !signal.aborted; slices++) {
    const result = await wallet.process_transparent_history_slice(
      TRANSPARENT_HISTORY_SLICE_MS,
      signal
    )
    if (result.state !== 'more' || !result.pending || result.retryAfterMs !== undefined) break
  }
  await saveWalletDb(`${network}_${walletId}`, await serializeWalletSnapshot(walletId, wallet), {
    replaceSyncJournal: { expected: journal }
  })
}

interface ZcashSessionCredential {
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly globalUnlockEpoch: string
  readonly mnemonic: string
}

const sessionCredentials = new Map<string, ZcashSessionCredential>()
const sessionPublicKeys = new Map<
  string,
  {
    globalUnlockEpoch: string
    credentialGenerationId: string
    network: Network
    accounts: Map<number, ReturnType<typeof prepareAccountPublicKeys>>
  }
>()
const BONSAI_DISCOVERY_PAGE_SIZE = 8

function assertPaymentSession(
  walletId: string,
  wallet: WebWallet,
  credential: ZcashSessionCredential | undefined
) {
  if (
    wallets.get(walletId)?.instance !== wallet ||
    sessionCredentials.get(walletId) !== credential
  ) {
    throw new Error('Wallet credential session changed during Zcash payment')
  }
}

interface PlainWalletSummary {
  chain_tip_height: number
  fully_scanned_height: number
  next_sapling_subtree_index: number
  account_balances: any
}

const lastSummaryCache = new Map<string, PlainWalletSummary>()

async function runWithFreshCommitmentTrees<T>(
  walletId: string,
  wallet: WebWallet,
  operation: () => Promise<T>,
  { refreshChainState = true, historyPrepared = false } = {}
): Promise<T> {
  return runWithCommitmentTreeRecovery({
    refresh: async () => {
      if (!refreshChainState) return
      await wallet.sync_session_setup()
      markChainReady(walletId)
    },
    recover: async (minimumBlocks = 0) => {
      await wallet.sync_next_batch_optimized(
        Math.max(minimumBlocks, WALLET_CONFIG.SYNC.BATCH_MAX_BLOCKS)
      )
    },
    pendingScanBlocks: async () => {
      const summary = await getSummaryOrCached(walletId)
      return summary ? Math.max(0, summary.chain_tip_height - summary.fully_scanned_height) : 0
    },
    operation,
    recoverTransparentHistory: historyPrepared
      ? undefined
      : () => prepareTransparentHistory(walletId, wallet)
  })
}

const mempool = new MempoolObserver(
  walletOperationQueue,
  walletId => {
    const entry = wallets.get(walletId)
    return entry?.chainReady && !entry.blank ? entry : undefined
  },
  (subscriptionId, entries) => self.postMessage({ type: 'MEMPOOL_HITS', subscriptionId, entries }),
  (walletId, network) => {
    const session = sessionPublicKeys.get(walletId)
    if (session?.network !== network) return
    const defaults = new Map<number, string>()
    for (const [index, { bonsai }] of session.accounts) if (bonsai) defaults.set(index, bonsai)
    return defaults
  }
)

function replaceWalletInstance(walletId: string, next?: WalletEntry) {
  const previous = wallets.get(walletId)
  if (previous) {
    votingRuntime.dispose(walletId)
    try {
      previous.instance.free()
    } catch (error) {
      console.warn(`[Worker] Failed to free wallet ${walletId}:`, error)
    }
  }
  if (next) wallets.set(walletId, next)
  else {
    wallets.delete(walletId)
    lastSummaryCache.delete(walletId)
  }
  mempool.walletChanged(walletId)
}

function recordCreatedAccount(walletId: string, accountIndex: number, accountId: number) {
  const entry = getWalletEntry(walletId)
  entry.blank = false
  entry.accountIdsByHdIndex.set(accountIndex, accountId)
  mempool.walletChanged(walletId)
}

function markChainReady(walletId: string) {
  const entry = getWalletEntry(walletId)
  entry.subtreeRoots = 'fresh'
  if (!entry.chainReady) {
    entry.chainReady = true
    mempool.walletChanged(walletId)
  }
}

function toPlainSummary(summary: any): PlainWalletSummary | null {
  if (!summary) return null
  const toNumber = (val: any) => (typeof val === 'bigint' ? Number(val) : val)
  return {
    chain_tip_height: toNumber(summary.chain_tip_height),
    fully_scanned_height: toNumber(summary.fully_scanned_height),
    next_sapling_subtree_index: toNumber(summary.next_sapling_subtree_index),
    account_balances: summary.account_balances
  }
}

async function getSummaryOrCached(
  walletId: string,
  requireFresh = false
): Promise<PlainWalletSummary | null> {
  const entry = getWalletEntry(walletId)
  if (entry.subtreeRoots === 'replayed') {
    if (requireFresh === true) return null
    console.log(`[Worker] Summary gate closed for ${walletId}, serving cached summary`)
    return lastSummaryCache.get(walletId) ?? null
  }
  const plain = toPlainSummary(await entry.instance.get_wallet_summary())
  if (plain) lastSummaryCache.set(walletId, plain)
  return plain
}

function readAccountBalance(summary: PlainWalletSummary | null, accountId: number) {
  const balances = summary?.account_balances
  const accountBalance = Array.isArray(balances)
    ? balances.find(entry => Array.isArray(entry) && entry[0] === accountId)?.[1]
    : balances instanceof Map
      ? balances.get(accountId)
      : balances?.[accountId]
  return accountBalance ? mapWasmAccountBalanceToZcashBalance(accountBalance) : zeroZcashBalance()
}

function verifyTransparentSend(
  summary: PlainWalletSummary | null,
  accountId: number,
  amount: bigint
): void {
  if (!summary) throw new Error('Wallet balance is unavailable')
  assertTransparentFundsSpendable(
    formatBaseUnitDecimalAmount(amount, ZEC_DECIMALS),
    readAccountBalance(summary, accountId)
  )
}

async function getOneClickExpiryDeltaBlocks(walletId: string, wallet: WebWallet): Promise<number> {
  const summary = await getSummaryOrCached(walletId)
  const networkTip = Number(await wallet.get_latest_block())
  return resolveOneClickExpiryDeltaBlocks(
    summary?.chain_tip_height ?? 0,
    networkTip,
    DEFAULT_EXPIRY_DELTA_BLOCKS
  )
}

async function checkBonsaiExpiry(walletId: string): Promise<void> {
  const summary = await getSummaryOrCached(walletId, true).catch(() => null)
  if (!summary) throw new ZcashSyncRequiredError()
  const { network, lightwalletdUrl } = getWalletEntry(walletId)
  const primaryTip = await lightwalletd({ id: network, rpcUrl: lightwalletdUrl })
    .getLatestBlockHeight()
    .catch(() => {
      throw new ZcashSyncRequiredError()
    })
  assertBonsaiExpiryReady(summary, primaryTip)
}

function getWalletNet(walletId: string): 'main' | 'test' {
  return getWalletEntry(walletId).network === 'mainnet' ? 'main' : 'test'
}

function parsePositiveZats(value: unknown, errorMessage: string): bigint {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) {
    throw new Error(errorMessage)
  }
  const zats = BigInt(value)
  if (BigInt.asUintN(64, zats) !== zats) throw new Error(errorMessage)
  return zats
}

function getTransferOutputAddress(
  walletId: string,
  recipient: string,
  fundingSource: RPCSchema['transaction.send']['request']['fundingSource'],
  memo?: string,
  nu8 = false
): string {
  const network = getWalletNet(walletId) === 'main' ? 'mainnet' : 'testnet'
  if (nu8 && (!supportsBonsaiDiscovery(network) || memo)) {
    throw new Error('NU8 payment is unavailable for this network or memo.')
  }
  try {
    return zcashTransferOutputAddress(recipient, network, fundingSource, memo)
  } catch (error) {
    if (!nu8 || !parse_unified_address(getWalletNet(walletId), recipient).bonsai) throw error
    return recipient
  }
}

function requireSessionIdentifier(value: unknown, label: string, prefix: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 256 ||
    !value.startsWith(prefix) ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function requireCredentialCapsule(
  value: unknown,
  keyDomainId: string,
  credentialGenerationId: string
): ZcashCredentialCapsule {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== 5
  ) {
    throw new Error('Invalid Zcash credential capsule')
  }
  const capsule = value as Partial<ZcashCredentialCapsule>
  if (
    capsule.schemaVersion !== 1 ||
    capsule.keyDomainId !== keyDomainId ||
    capsule.credentialGenerationId !== credentialGenerationId ||
    !(capsule.iv instanceof Uint8Array) ||
    capsule.iv.byteLength !== 12 ||
    !(capsule.ciphertext instanceof Uint8Array) ||
    capsule.ciphertext.byteLength === 0 ||
    capsule.ciphertext.byteLength > 1_100_000
  ) {
    throw new Error('Invalid Zcash credential capsule')
  }
  return {
    schemaVersion: 1,
    keyDomainId,
    credentialGenerationId,
    iv: new Uint8Array(capsule.iv),
    ciphertext: new Uint8Array(capsule.ciphertext)
  }
}

async function openCredentialCapsule(
  masterKey: CryptoKey,
  globalUnlockEpoch: string,
  capsule: ZcashCredentialCapsule
): Promise<string> {
  if (
    !(masterKey instanceof CryptoKey) ||
    masterKey.type !== 'secret' ||
    masterKey.extractable ||
    masterKey.algorithm.name !== 'AES-GCM' ||
    !masterKey.usages.includes('decrypt')
  ) {
    throw new Error('Invalid Zcash credential capsule key')
  }
  const additionalData = new TextEncoder().encode(
    JSON.stringify({
      schemaVersion: 1,
      globalUnlockEpoch,
      keyDomainId: capsule.keyDomainId,
      credentialGenerationId: capsule.credentialGenerationId
    })
  )
  let plaintext: ArrayBuffer
  try {
    plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: capsule.iv as BufferSource,
        additionalData: additionalData as BufferSource
      },
      masterKey,
      capsule.ciphertext as BufferSource
    )
  } catch {
    throw new Error('Zcash credential capsule decryption failed')
  } finally {
    additionalData.fill(0)
    capsule.iv.fill(0)
    capsule.ciphertext.fill(0)
  }

  const plaintextBytes = new Uint8Array(plaintext)
  try {
    const decoded: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(plaintextBytes)
    )
    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      Array.isArray(decoded) ||
      Object.keys(decoded).length !== 1 ||
      typeof (decoded as { mnemonic?: unknown }).mnemonic !== 'string'
    ) {
      throw new Error('Invalid Zcash credential capsule plaintext')
    }
    const mnemonic = (decoded as { mnemonic: string }).mnemonic
    validate_mnemonic(mnemonic)
    return mnemonic
  } catch {
    throw new Error('Invalid Zcash credential capsule plaintext')
  } finally {
    plaintextBytes.fill(0)
  }
}

function resolveWalletMnemonic(walletId: string, supplied?: string): string {
  const bound = sessionCredentials.get(walletId)
  if (supplied !== undefined) {
    if (bound && bound.mnemonic !== supplied) throw new Error('Credential session seed mismatch')
    return supplied
  }
  if (!bound) throw new Error('Wallet credential session is locked')
  return bound.mnemonic
}

function encodeAccountViewingKey(network: 'main' | 'test', mnemonic: string, accountIndex: number) {
  const spendingKey = mnemonic_to_spending_key(network, mnemonic, '', accountIndex)
  try {
    const viewingKey = spendingKey.to_unified_full_viewing_key()
    try {
      return viewingKey.encode(network)
    } finally {
      viewingKey.free()
    }
  } finally {
    spendingKey.free()
  }
}

function prepareAccountPublicKeys(network: Network, mnemonic: string, accountIndex: number) {
  const net = network === 'mainnet' ? 'main' : 'test'
  const addresses = mapWasmAccountAddresses(mnemonic_to_addresses(net, mnemonic, '', accountIndex))
  const ufvk = encodeAccountViewingKey(net, mnemonic, accountIndex)
  const keys = deriveZcashViewingKeyIdentities(ufvk, network, addresses)
  let bonsai: string | undefined
  if (accountIndex !== SIGNING_ACCOUNT_INDEX) {
    try {
      bonsai = mnemonic_to_bonsai_address(net, mnemonic, '', accountIndex)
    } catch {
      console.warn('[Worker] Bonsai address derivation unavailable')
    }
  }
  return { ...keys, bonsai }
}

function deriveWalletAddresses(network: Network, mnemonic: string, accountIndex: number) {
  const net = network === 'mainnet' ? 'main' : 'test'
  const addresses: RPCSchema['mnemonic.toAddresses']['response'] = mnemonic_to_addresses(
    net,
    mnemonic,
    '',
    accountIndex
  )
  if ((!addresses.sapling || !addresses.sapling_zs) && addresses.unified) {
    try {
      const parsed = parse_unified_address(net, addresses.unified)
      if (parsed.sapling) addresses.sapling = parsed.sapling
    } catch (error) {
      console.warn('[Worker] Failed to parse unified address for sapling extraction', error)
    }
  }
  return addresses
}

async function createWalletAccount(
  walletId: string,
  seedPhrase: string,
  accountIndex: number,
  birthdayHeight?: number
): Promise<number> {
  return walletOperationQueue.run(walletId, async () => {
    const entry = getWalletEntry(walletId)
    const w = entry.instance

    const session = sessionPublicKeys.get(walletId)
    if (session && session.network === entry.network && !session.accounts.has(accountIndex)) {
      const keys = prepareAccountPublicKeys(entry.network, seedPhrase, accountIndex)
      session.accounts.set(accountIndex, keys)
    }

    let effectiveBirthdayHeight = birthdayHeight
    if (!effectiveBirthdayHeight || effectiveBirthdayHeight <= 0) {
      try {
        const blockBigInt = await w.get_latest_block()
        effectiveBirthdayHeight = getSafeNewWalletBirthdayHeight(Number(blockBigInt))
      } catch (error) {
        console.warn('[Worker] Failed to get network latest block, using undefined', error)
        effectiveBirthdayHeight = undefined
      }
    }

    const existingId = await findAccountIdByHdIndex(walletId, w, accountIndex)
    if (existingId !== null) {
      console.log(
        `[Worker] HD index ${accountIndex} already registered as account ${existingId}, reusing`
      )
      return existingId
    }

    const accountId = await w.create_account(
      `Account_${accountIndex}`,
      seedPhrase,
      accountIndex,
      effectiveBirthdayHeight
    )
    recordCreatedAccount(walletId, accountIndex, accountId)
    return accountId
  })
}

const debugLogsEnabled = typeof __DEBUG_LOGS__ !== 'boolean' || __DEBUG_LOGS__
const originalConsoleWarn = debugLogsEnabled ? console.warn : undefined
const originalConsoleError = console.error

let activeWalletId: string | undefined
installWorkerLogForwarding(() => activeWalletId)

//
// Initialize WASM
let initPromise: Promise<void> | null = null
let rayonReady = false
const votingRuntime = createZcashVotingRuntime({
  wallets,
  sessionCredentials,
  runForWallet: walletOperationQueue.run.bind(walletOperationQueue),
  parallelProofsReady: () => rayonReady,
  warn: originalConsoleWarn
})

async function initializeWasm() {
  if (isWasmInitialized) return

  // If initialization is already in progress, wait for it
  if (initPromise) {
    console.log('[Worker] Waiting for existing initialization...')
    await initPromise
    return
  }

  initPromise = (async () => {
    try {
      const wasmUrl = (await import('../../lib/wasm-pkg/zcash_wallet_wasm_bg.wasm?url')).default
      const wasmBytes = await loadPinnedZcashWasmBinary(wasmUrl)
      await init({ module_or_path: wasmBytes })

      console.log(
        `[Worker] crossOriginIsolated: ${typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated}`
      )

      if (typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated) {
        try {
          // Rayon pool size defaults to the device's logical cores. A build-time
          // cap (VITE_WASM_THREADS) lets low-power devices and perf benchmarks
          // bound the pool without touching runtime core detection.
          const cores = navigator.hardwareConcurrency || 4
          const cap = Number(import.meta.env.VITE_WASM_THREADS)
          const threads = Number.isInteger(cap) && cap > 0 ? Math.min(cap, cores) : cores
          console.log(
            `[Worker] Initializing thread pool with ${threads} threads (cores=${cores}, cap=${import.meta.env.VITE_WASM_THREADS ?? 'unset'})...`
          )
          await initThreadPool(threads)
          rayonReady = true
          console.log('[Worker] Thread pool initialized')
        } catch (e) {
          console.warn('[Worker] Failed to init thread pool, falling back to single thread', e)
        }
      } else {
        console.warn(
          '[Worker] crossOriginIsolated is FALSE. Multi-threading disabled. Sync will block the worker.'
        )
      }

      isWasmInitialized = true
    } catch (e) {
      console.error('[Worker] initializeWasm failed:', e)
      initPromise = null
      throw e
    } finally {
      activeWalletId = undefined
    }
  })()

  await initPromise
}

const SEND_RPC_METHODS: ReadonlySet<RPCMethod> = new Set([
  'transaction.send',
  'transaction.oneclick_shield',
  'pczt.create',
  'pczt.shieldCreate',
  'pczt.proveSend'
])

type WorkerRequest =
  | RPCRequest<RPCMethod>
  | { type: 'CONFIGURE_MEMPOOL'; subscription: MempoolSubscription | null }

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  if ('type' in event.data && event.data.type === 'CONFIGURE_MEMPOOL') {
    mempool.configure(event.data.subscription)
    return
  }
  if (!('method' in event.data)) return
  const { id, method, payload } = event.data
  const replayReceivedAt = method === 'wallet.replayJournalEntries' ? performance.now() : 0
  activeWalletId = (payload as any)?.walletId
  const votingRequest = isVotingWorkerRequest(event.data) ? event.data : null
  let votingStage: VotingWorkerStage = 'wasm-init'
  const endSend = SEND_RPC_METHODS.has(method) ? workerTransport?.beginSend() : undefined

  try {
    // Ensure WASM is initialized for all methods
    if (
      !isWasmInitialized &&
      (method === 'credential.getBonsaiReceiveAddresses' ||
        method === 'credential.cancelBonsaiReceiveAddresses')
    ) {
      const result = method === 'credential.getBonsaiReceiveAddresses' ? [] : true
      self.postMessage({ id, method, result } satisfies RPCResponse<RPCMethod>)
      return
    }
    if (!isWasmInitialized) {
      await initializeWasm()
    }
    if (votingRequest) {
      votingStage = 'wallet-queue'
      const result = await votingRuntime.run(votingRequest, stage => {
        votingStage = stage
      })
      self.postMessage({ id, method, result } satisfies RPCResponse<RPCMethod>)
      return
    }

    let result: any

    function getWallet(walletId: string): WebWallet {
      return getWalletEntry(walletId).instance
    }

    async function getBroadcastWallet(walletId: string): Promise<WebWallet> {
      const wallet = getWallet(walletId)
      const privateRoute = await workerTransport?.usesPrivateBroadcast()
      wallet.set_broadcast_policy(privateRoute ? { maxEndpoints: 1 } : BROADCAST_POLICY)
      return wallet
    }

    function runForWallet<T>(
      walletId: string,
      operation: () => Promise<T>,
      signal?: AbortSignal
    ): Promise<T> {
      return CONCURRENT_WALLET_READS.has(method)
        ? walletOperationQueue.runRead(walletId, operation, signal)
        : walletOperationQueue.run(walletId, operation)
    }

    function runWalletSync<T>(walletId: string, operation: () => Promise<T>): Promise<T> {
      return runForWallet(walletId, () =>
        workerTransport ? workerTransport.duringWalletSync(operation) : operation()
      )
    }

    switch (method) {
      case 'wallet.exportViewingKey': {
        const input = payload as RPCSchema['wallet.exportViewingKey']['request']
        if (input.network !== 'mainnet' && input.network !== 'testnet') {
          throw new Error('Invalid Zcash network')
        }
        const network = input.network === 'mainnet' ? 'main' : 'test'
        try {
          if ('ufvk' in input) {
            const viewingKey = new UnifiedFullViewingKey(network, input.ufvk)
            try {
              result = viewingKey.encode(network)
            } finally {
              viewingKey.free()
            }
          } else {
            if (input.keyDomainId !== input.walletId || !isZcashAccountIndex(input.accountIndex)) {
              throw new Error('Invalid Zcash viewing key export binding')
            }
            const capsule = requireCredentialCapsule(
              input.capsule,
              input.keyDomainId,
              input.credentialGenerationId
            )
            const mnemonic = await openCredentialCapsule(
              input.masterKey,
              input.globalUnlockEpoch,
              capsule
            )
            result = encodeAccountViewingKey(network, mnemonic, input.accountIndex)
          }
        } catch {
          throw new Error('Zcash viewing key is unavailable for this account and network')
        }
        break
      }
      case 'credential.preparePublicKeys':
      case 'credential.bind': {
        const input = payload as RPCSchema[
          | 'credential.bind'
          | 'credential.preparePublicKeys']['request']
        const {
          walletId,
          keyDomainId,
          credentialGenerationId,
          globalUnlockEpoch,
          masterKey,
          capsule
        } = input
        const parsedWalletId = requireSessionIdentifier(walletId, 'wallet ID', '')
        const parsedKeyDomainId = requireSessionIdentifier(keyDomainId, 'key domain ID', '')
        const parsedGenerationId = requireSessionIdentifier(
          credentialGenerationId,
          'credential generation ID',
          'credential-generation:'
        )
        const parsedEpoch = requireSessionIdentifier(
          globalUnlockEpoch,
          'global unlock epoch',
          'global-unlock:'
        )
        if (parsedWalletId !== parsedKeyDomainId) {
          throw new Error('Zcash credential session wallet binding mismatch')
        }
        const parsedCapsule = requireCredentialCapsule(
          capsule,
          parsedKeyDomainId,
          parsedGenerationId
        )
        const mnemonic = await openCredentialCapsule(masterKey, parsedEpoch, parsedCapsule)
        if ('accountIndexes' in input) {
          const { network, accountIndexes } = input
          const accounts = new Map<number, ReturnType<typeof prepareAccountPublicKeys>>()
          for (const index of new Set([...accountIndexes, SIGNING_ACCOUNT_INDEX])) {
            accounts.set(index, prepareAccountPublicKeys(network, mnemonic, index))
          }
          sessionPublicKeys.set(parsedWalletId, {
            globalUnlockEpoch: parsedEpoch,
            credentialGenerationId: parsedGenerationId,
            network,
            accounts
          })
          result = true
          break
        }
        sessionCredentials.clear()
        sessionCredentials.set(
          parsedWalletId,
          Object.freeze({
            keyDomainId: parsedKeyDomainId,
            credentialGenerationId: parsedGenerationId,
            globalUnlockEpoch: parsedEpoch,
            mnemonic
          })
        )
        result = true
        break
      }
      case 'credential.getState': {
        const { walletId, keyDomainId, credentialGenerationId, globalUnlockEpoch } =
          payload as RPCSchema['credential.getState']['request']
        const credential = sessionCredentials.get(walletId)
        result =
          credential?.keyDomainId === keyDomainId &&
          credential.credentialGenerationId === credentialGenerationId &&
          credential.globalUnlockEpoch === globalUnlockEpoch
            ? 'unlocked'
            : 'locked'
        break
      }
      case 'credential.cancelBonsaiReceiveAddresses': {
        const { walletId, requestId } =
          payload as RPCSchema['credential.cancelBonsaiReceiveAddresses']['request']
        const probe = bonsaiReceiveProbes.get(walletId)
        if (probe && probe.requestId === requestId) {
          probe.controller.abort()
          await probe.work.catch(() => {})
        }
        result = true
        break
      }
      case 'credential.getBonsaiReceiveAddresses': {
        const { walletId, network, globalUnlockEpoch, requestId } =
          payload as RPCSchema['credential.getBonsaiReceiveAddresses']['request']
        if (bonsaiReceiveProbes.has(walletId)) {
          result = []
          break
        }
        const controller = new AbortController()
        const { signal } = controller
        const work = runForWallet(
          walletId,
          async () => {
            const entry = wallets.get(walletId)
            if (entry?.network !== network) return []
            const ready = await entry.instance.bonsai_receive_ready_interruptible(signal)
            if (!ready || signal.aborted || wallets.get(walletId) !== entry) return []
            const receivers: RPCSchema['credential.getBonsaiReceiveAddresses']['response'] = []
            for (const [id, keys] of sessionPublicKeys) {
              if (keys.network !== network || keys.globalUnlockEpoch !== globalUnlockEpoch) continue
              for (const [accountIndex, { bonsai }] of keys.accounts) {
                if (bonsai) receivers.push({ walletId: id, accountIndex, bonsai })
              }
            }
            return receivers
          },
          signal
        )
        bonsaiReceiveProbes.set(walletId, { requestId, globalUnlockEpoch, controller, work })
        try {
          result = await work
          if (signal.aborted) result = []
        } catch (error) {
          if (!signal.aborted) throw error
          result = []
        } finally {
          bonsaiReceiveProbes.delete(walletId)
        }
        break
      }
      case 'credential.getBonsaiAccountPage': {
        const input = payload as RPCSchema['credential.getBonsaiAccountPage']['request']
        const walletId = requireSessionIdentifier(input.walletId, 'wallet ID', '')
        const { accountId, startIndex, checkpoint } = input
        if (!Number.isInteger(accountId) || accountId < 0 || accountId > 0xffffffff) {
          throw new Error('Invalid Bonsai account ID')
        }
        if (!isZcashAccountIndex(startIndex)) throw new Error('Invalid Bonsai receiver index')
        if (startIndex > 0 && checkpoint === undefined) {
          throw new Error('Bonsai discovery requires the previous page checkpoint to resume')
        }
        if (
          checkpoint !== undefined &&
          (typeof checkpoint !== 'object' ||
            checkpoint === null ||
            !Number.isInteger(checkpoint.height) ||
            checkpoint.height < 0 ||
            checkpoint.height > 0xffffffff ||
            typeof checkpoint.blockHash !== 'string' ||
            !/^[0-9a-f]{64}$/i.test(checkpoint.blockHash))
        ) {
          throw new Error('Invalid Bonsai discovery checkpoint')
        }
        result = await runForWallet(walletId, async () => {
          const wallet = getWallet(walletId)
          const credential = sessionCredentials.get(walletId)
          if (!credential) throw new Error('Wallet credential session is locked')

          const page = await wallet.bonsai_discover_account(
            accountId,
            credential.mnemonic,
            '',
            startIndex,
            BONSAI_DISCOVERY_PAGE_SIZE,
            checkpoint?.height,
            checkpoint?.blockHash
          )
          if (sessionCredentials.get(walletId) !== credential) {
            throw new Error('Wallet credential session changed during Bonsai discovery')
          }
          return page
        })
        break
      }
      case 'credential.quoteBonsaiTransfer': {
        const input = payload as RPCSchema['credential.quoteBonsaiTransfer']['request']
        const walletId = requireSessionIdentifier(input.walletId, 'wallet ID', '')
        const { accountId, accountIndex, receiverIndex, to, amountZats } = input
        if (!Number.isInteger(accountId) || accountId < 0 || accountId > 0xffffffff) {
          throw new Error('Invalid Bonsai account ID')
        }
        if (!isZcashAccountIndex(accountIndex)) throw new Error('Invalid Zcash account index')
        if (!isZcashAccountIndex(receiverIndex)) throw new Error('Invalid Bonsai receiver index')
        assertZcashTransferFunding(to, 'bonsai')
        const valueZats =
          amountZats === undefined
            ? undefined
            : parsePositiveZats(amountZats, 'Invalid Bonsai amount in zatoshis')
        result = await runForWallet(walletId, async () => {
          const wallet = getWallet(walletId)
          if ((await wallet.get_account_hd_index(accountId)) !== accountIndex) {
            throw new Error('Bonsai account does not match the requested account index')
          }
          const quote = await wallet.bonsai_estimate_transfer(
            accountId,
            receiverIndex,
            to,
            valueZats,
            DEFAULT_EXPIRY_DELTA_BLOCKS
          )
          if (
            !quote ||
            typeof quote.amountZats !== 'string' ||
            !/^[1-9]\d*$/.test(quote.amountZats) ||
            (amountZats !== undefined && quote.amountZats !== amountZats) ||
            typeof quote.feeZats !== 'string' ||
            !/^\d+$/.test(quote.feeZats) ||
            typeof quote.quoteId !== 'string' ||
            !quote.quoteId
          ) {
            throw new Error('Invalid Bonsai quote returned by WASM')
          }
          return { amountZats: quote.amountZats, feeZats: quote.feeZats, quoteId: quote.quoteId }
        })
        break
      }
      case 'credential.lockAll': {
        mempool.stop()
        const { globalUnlockEpoch } = payload as RPCSchema['credential.lockAll']['request']
        for (const probe of bonsaiReceiveProbes.values()) {
          if (probe.globalUnlockEpoch === globalUnlockEpoch) probe.controller.abort()
        }
        for (const [walletId, keys] of sessionPublicKeys) {
          if (keys.globalUnlockEpoch === globalUnlockEpoch) sessionPublicKeys.delete(walletId)
        }
        for (const [walletId, credential] of sessionCredentials) {
          if (credential.globalUnlockEpoch === globalUnlockEpoch)
            sessionCredentials.delete(walletId)
        }
        await Promise.all([...transparentHistorySlices.keys()].map(stopTransparentHistory))
        result = true
        break
      }
      case 'init': {
        const {
          walletId,
          network,
          lightwalletdUrl,
          lightwalletdFallbackUrls = [],
          compactBlockCdn,
          dbBytes,
          zeroIndexerOptions,
          syncRecovery
        } = payload as RPCSchema['init']['request']
        result = await walletOperationQueue.runLifecycle(walletId, async () => {
          console.log(
            `[Worker] Init called walletId=${walletId}, network=${network}, dbBytes=${dbBytes ? dbBytes.length + ' bytes' : 'none'}`
          )

          const net = network === 'mainnet' ? 'main' : 'test'

          const entry = wallets.get(walletId)
          const broadcastOptions = latestZeroIndexerOptions.has(network)
            ? (latestZeroIndexerOptions.get(network) ?? null)
            : parseZeroIndexerRuntimeOptions(zeroIndexerOptions ?? null)
          const configUnchanged =
            !!entry &&
            entry.network === network &&
            entry.lightwalletdUrl === lightwalletdUrl &&
            JSON.stringify(entry.lightwalletdFallbackUrls) ===
              JSON.stringify(lightwalletdFallbackUrls) &&
            entry.compactBlockCdnUrl === (compactBlockCdn?.baseUrl ?? null)
          // A blank shell (zero accounts) is never newer than a persisted
          // snapshot; rebuild from dbBytes instead of reusing it.
          if (configUnchanged && !(dbBytes && entry.blank)) {
            if (JSON.stringify(entry.zeroIndexerOptions) !== JSON.stringify(broadcastOptions)) {
              await stopTransparentHistory(walletId)
              entry.instance.set_zero_indexer_options(broadcastOptions)
              entry.zeroIndexerOptions = broadcastOptions
            }
            if (dbBytes) {
              console.log(
                `[Worker] ✅ Reusing WebWallet for ${walletId} (in-memory state is newer than persisted db)`
              )
            } else {
              console.log(`[Worker] ✅ Reusing WebWallet for ${walletId} (config unchanged)`)
            }
            return true
          }
          if (configUnchanged) {
            console.warn(
              `[Worker] Blank wallet instance for ${walletId} cannot shadow persisted db, rebuilding from snapshot`
            )
          }

          if (entry) await stopTransparentHistory(walletId)
          // A wallet's node limits are fixed here: one built while requests are routed keeps
          // the tunnel's limits until it is rebuilt.
          const lightwalletdOptions = {
            fallbackUrls: [...lightwalletdFallbackUrls],
            transparentHistoryMode: 'background' as const,
            ...(workerTransport ? routedLightwalletdLimits(await workerTransport.routing()) : {})
          }
          let dbData = dbBytes ? new Uint8Array(dbBytes) : null
          let wallet: WebWallet
          let restoredFromDb = false
          let accountIndices = new Map<number, number>()

          try {
            wallet = new WebWallet(
              net,
              lightwalletdUrl,
              dbData,
              WALLET_CONFIG.WASM_CONFIRMATIONS_POLICY,
              compactBlockCdn ?? null,
              broadcastOptions,
              lightwalletdOptions
            )
            if (dbData) {
              try {
                // A WASM panic inside this async call (e.g. corrupted snapshot
                // with chain state but no accounts) leaves the promise pending
                // forever, so race a timeout and treat it as a poisoned module.
                const healthSummary = toPlainSummary(
                  await Promise.race([
                    wallet.get_wallet_summary(),
                    new Promise<never>((_, reject) =>
                      setTimeout(
                        () => reject(new Error('HEALTH_CHECK_TIMEOUT: WASM likely panicked')),
                        10_000
                      )
                    )
                  ])
                )
                if (
                  healthSummary &&
                  Array.isArray(healthSummary.account_balances) &&
                  healthSummary.account_balances.length === 0
                ) {
                  throw new Error('Persisted DB has chain state but no accounts')
                }
                if (healthSummary) {
                  lastSummaryCache.set(walletId, healthSummary)
                  accountIndices = await mapWasmAccountIdsByHdIndex(
                    healthSummary.account_balances,
                    id => wallet.get_account_hd_index(id)
                  )
                }
                restoredFromDb = true
              } catch (healthErr) {
                console.error(
                  `[Worker] ⚠️ Persisted DB health check failed (${dbData.length} bytes), data is corrupted:`,
                  healthErr
                )
                const healthMsg = healthErr instanceof Error ? healthErr.message : ''
                if (!healthMsg.includes('HEALTH_CHECK_TIMEOUT')) {
                  try {
                    wallet.free()
                  } catch {
                    /* ignore */
                  }
                }
                throw healthErr
              }
            }
          } catch (e) {
            const errMsg = e instanceof Error ? e.message : String(e)
            if (errMsg.includes('HEALTH_CHECK_TIMEOUT')) {
              // The WASM module is poisoned by the panic; no fallback instance
              // can be trusted. Propagate so the host recreates the worker.
              throw e
            }
            if (dbData && entry) {
              console.error(
                `[Worker] ⚠️ Failed to restore from persisted DB (${dbData.length} bytes), keeping existing wallet:`,
                e
              )
              return true
            }
            if (dbData) {
              console.error(
                `[Worker] ⚠️ Failed to restore from persisted DB (${dbData.length} bytes), creating empty wallet:`,
                e
              )
              dbData = null
              restoredFromDb = false
              wallet = new WebWallet(
                net,
                lightwalletdUrl,
                null,
                WALLET_CONFIG.WASM_CONFIRMATIONS_POLICY,
                compactBlockCdn ?? null,
                broadcastOptions,
                lightwalletdOptions
              )
            } else {
              throw e
            }
          }

          if (!syncRecovery || !restoredFromDb || entry) feeQuotes.invalidateWallet(walletId)
          replaceWalletInstance(walletId, {
            instance: wallet,
            accountIdsByHdIndex: accountIndices,
            blank: !restoredFromDb,
            subtreeRoots: 'cold',
            chainReady: restoredFromDb,
            network,
            lightwalletdUrl,
            lightwalletdFallbackUrls,
            compactBlockCdnUrl: compactBlockCdn?.baseUrl ?? null,
            zeroIndexerOptions: broadcastOptions
          })
          console.log(
            `[Worker] WebWallet created for ${walletId}${restoredFromDb ? ' (with persisted db)' : ''}`
          )

          return restoredFromDb ? true : 'empty'
        })
        break
      }
      case 'zeroIndexer.setOptions': {
        const { network, options: rawOptions } =
          payload as RPCSchema['zeroIndexer.setOptions']['request']
        if (network !== 'mainnet' && network !== 'testnet') {
          throw new Error('Invalid privacy broadcast network')
        }
        const options = parseZeroIndexerRuntimeOptions(rawOptions)
        latestZeroIndexerOptions.set(network, options)
        const walletIds = new Set([...wallets.keys(), ...walletOperationQueue.walletIds()])
        await Promise.all(
          [...walletIds].map(walletId =>
            walletOperationQueue.runLifecycle(walletId, async () => {
              const current = wallets.get(walletId)
              if (!current || current.network !== network) return
              if (JSON.stringify(current.zeroIndexerOptions) === JSON.stringify(options)) return
              await stopTransparentHistory(walletId)
              current.instance.set_zero_indexer_options(options)
              current.zeroIndexerOptions = options
            })
          )
        )
        result = true
        break
      }

      // --- Mnemonic ---
      case 'mnemonic.generate': {
        const { wordCount } = payload as RPCSchema['mnemonic.generate']['request']
        result = generate_mnemonic(wordCount)
        break
      }
      case 'mnemonic.validate': {
        const { phrase } = payload as RPCSchema['mnemonic.validate']['request']
        try {
          validate_mnemonic(phrase)
          result = true
        } catch {
          result = false
        }
        break
      }
      case 'mnemonic.toSeed': {
        const { phrase } = payload as RPCSchema['mnemonic.toSeed']['request']
        result = mnemonic_to_seed(phrase, '')
        break
      }
      case 'mnemonic.toAddresses': {
        const { phrase, accountIndex, network } =
          payload as RPCSchema['mnemonic.toAddresses']['request']
        result = deriveWalletAddresses(network, phrase, accountIndex)
        console.log('[Worker] Generated addresses for account:', accountIndex)
        break
      }

      // --- Wallet ---
      case 'wallet.reset': {
        const { walletId: resetId, syncRecovery } = payload as RPCSchema['wallet.reset']['request']
        if (resetId) {
          bonsaiReceiveProbes.get(resetId)?.controller.abort()
          result = await walletOperationQueue.runLifecycle(resetId, async () => {
            await stopTransparentHistory(resetId)
            const entry = wallets.get(resetId)
            if (
              !entry ||
              !syncRecovery ||
              entry.network !== syncRecovery.network ||
              entry.lightwalletdUrl !== syncRecovery.lightwalletdUrl
            ) {
              feeQuotes.invalidateWallet(resetId)
            }
            replaceWalletInstance(resetId)
            return true
          })
        } else {
          for (const probe of bonsaiReceiveProbes.values()) probe.controller.abort()
          result = await walletOperationQueue.runGlobalLifecycle(async () => {
            console.warn('[Worker] Global reset: clearing ALL wallets')
            await Promise.all([...transparentHistorySlices.keys()].map(stopTransparentHistory))
            for (const id of wallets.keys()) {
              feeQuotes.invalidateWallet(id)
              replaceWalletInstance(id)
            }
            votingRuntime.dispose()
            sessionCredentials.clear()
            sessionPublicKeys.clear()
            return true
          })
        }
        break
      }

      case 'wallet.createAccount': {
        const { walletId, seedPhrase, accountIndex, birthdayHeight } =
          payload as RPCSchema['wallet.createAccount']['request']
        result = await createWalletAccount(walletId, seedPhrase, accountIndex, birthdayHeight)
        break
      }
      case 'wallet.createAccountFromSession': {
        const { walletId, accountIndex, birthdayHeight } =
          payload as RPCSchema['wallet.createAccountFromSession']['request']
        result = await createWalletAccount(
          walletId,
          resolveWalletMnemonic(walletId),
          accountIndex,
          birthdayHeight
        )
        break
      }
      case 'wallet.getSessionAddresses': {
        const { walletId, accountIndex, network } =
          payload as RPCSchema['wallet.getSessionAddresses']['request']
        result = deriveWalletAddresses(network, resolveWalletMnemonic(walletId), accountIndex)
        break
      }
      case 'wallet.getAccountIds': {
        const { walletId } = payload as RPCSchema['wallet.getAccountIds']['request']
        result = await runForWallet(walletId, async () => {
          const summary = await getSummaryOrCached(walletId)
          const ids: number[] = []
          if (summary && Array.isArray(summary.account_balances)) {
            for (const entry of summary.account_balances) {
              if (Array.isArray(entry) && entry.length >= 1) {
                ids.push(entry[0])
              }
            }
          }
          return ids
        })
        break
      }
      case 'wallet.getBonsaiBalance': {
        const { walletId, address } = payload as RPCSchema['wallet.getBonsaiBalance']['request']
        result = await runForWallet(walletId, () => getWallet(walletId).bonsai_get_balance(address))
        break
      }
      case 'wallet.getBonsaiStatus': {
        const { walletId } = payload as RPCSchema['wallet.getBonsaiStatus']['request']
        result = await runForWallet(walletId, () => getWallet(walletId).bonsai_status())
        break
      }
      case 'wallet.getAccountHdIndex': {
        const { walletId, accountId } = payload as RPCSchema['wallet.getAccountHdIndex']['request']
        result = await runForWallet(walletId, async () => {
          const index = (await getWallet(walletId).get_account_hd_index(accountId)) ?? null
          const accounts = wallets.get(walletId)?.accountIdsByHdIndex
          if (isZcashAccountIndex(index) && accounts && !accounts.has(index)) {
            accounts.set(index, accountId)
          }
          return index
        })
        break
      }
      case 'wallet.getBalance': {
        const { walletId, accountId } = payload as RPCSchema['wallet.getBalance']['request']
        result = await runForWallet(walletId, async () =>
          readAccountBalance(await getSummaryOrCached(walletId), accountId)
        )
        break
      }
      case 'wallet.syncNextBatch': {
        const { walletId, batchSize } = payload as RPCSchema['wallet.syncNextBatch']['request']
        result = await runWalletSync(walletId, async () => {
          const w = getWallet(walletId)
          const processed = await w.sync_next_batch(batchSize ?? undefined)
          markChainReady(walletId)
          return processed
        })
        break
      }
      case 'wallet.dbToBytes': {
        const { walletId } = payload as RPCSchema['wallet.dbToBytes']['request']
        result = await runForWallet(walletId, () =>
          serializeWalletSnapshot(walletId, getWallet(walletId))
        )
        break
      }
      case 'wallet.interruptSyncBatch': {
        const { walletId, batchId } = payload as RPCSchema['wallet.interruptSyncBatch']['request']
        const batch = activeSyncBatches.get(walletId)
        result = batch !== undefined && batch.batchId === batchId
        if (batch && result) batch.controller.abort()
        break
      }
      case 'wallet.prepareSyncBatch': {
        const { walletId, batchId, batchSize, refresh } =
          payload as RPCSchema['wallet.prepareSyncBatch']['request']
        if (activeSyncBatches.has(walletId)) throw new Error('SYNC_BUSY: wallet batch in progress')
        const controller = new AbortController()
        activeSyncBatches.set(walletId, { batchId, controller })
        try {
          result = await runWalletSync(walletId, async () => {
            if (controller.signal.aborted) return 'interrupted'
            const wallet = getWallet(walletId)
            const journalData = await wallet.prepare_sync_batch_interruptible(
              batchSize,
              refresh ?? true,
              controller.signal
            )
            if (journalData === 'interrupted' || journalData === 'refresh-interrupted') {
              return journalData
            }
            markChainReady(walletId)
            return journalData ?? null
          })
        } finally {
          activeSyncBatches.delete(walletId)
        }
        break
      }
      case 'wallet.syncSessionSetup': {
        const { walletId } = payload as { walletId: string }
        result = await runWalletSync(walletId, async () => {
          const w = getWallet(walletId)
          await w.sync_session_setup()
          markChainReady(walletId)
          return true
        })
        break
      }
      case 'wallet.replayJournalEntries': {
        const { walletId, entries, debugRequestId } = payload as Extract<
          RPCSchema['wallet.replayJournalEntries']['request'],
          { entries: Uint8Array[] }
        >
        result = await runForWallet(walletId, async () => {
          logDebugTiming(debugRequestId, 'worker-replay-queue', replayReceivedAt)
          const entry = getWalletEntry(walletId)
          if (entry.blank) {
            throw new Error(
              `Refusing to replay journal into blank wallet ${walletId}: no accounts to anchor the chain state`
            )
          }
          if (entry.subtreeRoots === 'cold') entry.subtreeRoots = 'replayed'
          await traceDebugStage(debugRequestId, 'worker-wasm-replay', () =>
            entry.instance.replay_journal_entries(entries)
          )
          return entries.length
        })
        break
      }
      case 'wallet.processTransparentHistory': {
        const { walletId, sliceId } =
          payload as RPCSchema['wallet.processTransparentHistory']['request']
        if (transparentHistorySlices.has(walletId)) {
          result = { state: 'busy', pending: true, walletChanged: false }
          break
        }
        const slice: NonNullable<ReturnType<typeof transparentHistorySlices.get>> = {
          sliceId,
          controller: new AbortController()
        }
        transparentHistorySlices.set(walletId, slice)
        try {
          await runForWallet(walletId, async () => {
            if (slice.controller.signal.aborted || wallets.get(walletId)?.blank) return
            const wallet = getWallet(walletId)
            slice.work = wallet.process_transparent_history_slice(
              TRANSPARENT_HISTORY_SLICE_MS,
              slice.controller.signal
            )
            void slice.work.catch(() => {})
          })
          result = (await slice.work) ?? {
            state: 'cancelled',
            pending: true,
            walletChanged: false
          }
        } finally {
          transparentHistorySlices.delete(walletId)
        }
        break
      }
      case 'wallet.cancelTransparentHistory': {
        const { walletId, sliceId } =
          payload as RPCSchema['wallet.cancelTransparentHistory']['request']
        const slice = transparentHistorySlices.get(walletId)
        if (slice?.sliceId === sliceId) slice.controller.abort()
        result = slice?.sliceId === sliceId
        break
      }
      case 'wallet.getLatestBlock': {
        const { walletId } = payload as RPCSchema['wallet.getLatestBlock']['request']
        result = Number(await runForWallet(walletId, () => getWallet(walletId).get_latest_block()))
        break
      }
      case 'wallet.getAccountBirthday': {
        const { walletId, accountId } = payload as RPCSchema['wallet.getAccountBirthday']['request']
        result = await runForWallet(walletId, () =>
          getWallet(walletId).get_account_birthday(accountId)
        )
        break
      }
      case 'wallet.getUnifiedAddresses': {
        const { walletId, accountId } =
          payload as RPCSchema['wallet.getUnifiedAddresses']['request']
        result = await runForWallet(walletId, () =>
          getWallet(walletId).get_unified_addresses(accountId)
        )
        break
      }
      case 'wallet.getNextShieldedAddress': {
        const { walletId, accountId } =
          payload as RPCSchema['wallet.getNextShieldedAddress']['request']
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)
          return await w.get_next_shielded_address(accountId)
        })
        break
      }
      case 'wallet.getTransactionHistory': {
        const { walletId, accountId } =
          payload as RPCSchema['wallet.getTransactionHistory']['request']
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)
          return await w.get_transaction_history(accountId)
        })
        break
      }
      case 'wallet.getWalletSummary': {
        const { walletId, requireFresh } =
          payload as RPCSchema['wallet.getWalletSummary']['request']
        result = await runForWallet(walletId, async () => {
          const summary = await getSummaryOrCached(walletId, requireFresh)
          return summary ? { ...summary, progress_height: summary.fully_scanned_height } : null
        })
        break
      }

      // --- Hardware wallet (watch-only UFVK + external PCZT signing) ---
      case 'wallet.createAccountUfvk': {
        const {
          walletId,
          accountName,
          ufvk,
          seedFingerprintHex,
          accountHdIndex,
          keySource,
          birthdayHeight
        } = payload as RPCSchema['wallet.createAccountUfvk']['request']
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)

          let effectiveBirthdayHeight = birthdayHeight
          if (!effectiveBirthdayHeight || effectiveBirthdayHeight <= 0) {
            const blockBigInt = await w.get_latest_block()
            effectiveBirthdayHeight = getSafeNewWalletBirthdayHeight(Number(blockBigInt))
          }

          const newAccountId = await w.create_account_ufvk(
            accountName,
            ufvk,
            hexToBytes(seedFingerprintHex),
            accountHdIndex,
            effectiveBirthdayHeight,
            keySource
          )
          recordCreatedAccount(walletId, accountHdIndex, newAccountId)
          return newAccountId
        })
        break
      }
      case 'pczt.create': {
        const {
          walletId,
          accountId,
          to,
          amount,
          memo,
          marginalFeeZats,
          feeQuoteId,
          signer,
          fundingSource: requestedFundingSource
        } = payload as RPCSchema['pczt.create']['request']
        const fundingSource = requireTransferFundingSource(requestedFundingSource)
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)
          const outputAddress = getTransferOutputAddress(walletId, to, fundingSource, memo)
          const memoBytes = memo ? new TextEncoder().encode(memo) : undefined
          const pczt = await runWithFreshCommitmentTrees(walletId, w, () => {
            const selectedFee = approvedFee(walletId, accountId, marginalFeeZats, feeQuoteId)
            return fundingSource === 'transparent'
              ? w.pczt_create_transparent(
                  accountId,
                  outputAddress,
                  BigInt(amount),
                  memoBytes,
                  BigInt(selectedFee.marginalFeeZats)
                )
              : w.pczt_create(
                  accountId,
                  outputAddress,
                  BigInt(amount),
                  memoBytes,
                  BigInt(selectedFee.marginalFeeZats)
                )
          })
          try {
            let inspected: PcztJson | null = null
            try {
              inspected = pczt.to_json()
            } catch (e) {
              console.warn('[Worker] PCZT inspection failed:', e)
            }
            // Keystone cannot sign Sapling. If the proposal selected any Sapling
            // notes, reject here so the user gets a clear message up front instead
            // of an "invalid QR" rejection on the device after a long scan.
            const saplingSpends = inspected?.sapling?.spends?.length ?? 0
            if (saplingSpends > 0 && signer !== 'ledger') {
              throw new Error(
                'SAPLING_UNSUPPORTED: transfer selected Sapling notes, which Keystone cannot sign'
              )
            }
            return {
              ...serializeForSigner(pczt),
              ...(signer === 'ledger'
                ? { ledgerDisplayAddress: getLedgerDisplayAddress(walletId, outputAddress) }
                : {})
            }
          } finally {
            pczt.free()
          }
        })
        break
      }
      case 'pczt.shieldCreate': {
        const { walletId, accountId, marginalFeeZats, feeQuoteId } =
          payload as RPCSchema['pczt.shieldCreate']['request']
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)
          const pczt = await runWithFreshCommitmentTrees(walletId, w, () => {
            const selectedFee = approvedFee(walletId, accountId, marginalFeeZats, feeQuoteId)
            return w.pczt_shield_create(accountId, BigInt(selectedFee.marginalFeeZats))
          })
          try {
            return serializeForSigner(pczt)
          } finally {
            pczt.free()
          }
        })
        break
      }
      case 'pczt.proveSend': {
        const { walletId, fullBase64, signedBase64, submissionDeadline } =
          payload as RPCSchema['pczt.proveSend']['request']
        result = await runForWallet(walletId, async () => {
          const w = await getBroadcastWallet(walletId)
          assertRheaSwapSubmissionDeadline(submissionDeadline)
          return proveHardwarePczt({
            readFull: () => Pczt.from_bytes(base64ToBytes(fullBase64)),
            readSigned: () => Pczt.from_bytes(base64ToBytes(signedBase64)),
            proveAndSend: combined => w.pczt_prove_and_send(combined)
          })
        })
        break
      }
      case 'pczt.ledgerPayload': {
        const { walletId, redactedBase64, accountIndex } =
          payload as RPCSchema['pczt.ledgerPayload']['request']
        result = await runForWallet(walletId, async () => {
          const pczt = Pczt.from_bytes(base64ToBytes(redactedBase64))
          try {
            return encodeLedgerWireValue(pczt.to_ledger_signing_payload(accountIndex))
          } finally {
            pczt.free()
          }
        })
        break
      }
      case 'pczt.applyLedgerSignatures': {
        const { walletId, redactedBase64, accountIndex, signatures } =
          payload as RPCSchema['pczt.applyLedgerSignatures']['request']
        result = await runForWallet(walletId, async () => {
          const pczt = Pczt.from_bytes(base64ToBytes(redactedBase64))
          try {
            const signed = pczt.apply_ledger_signatures(
              decodeLedgerSignatures(signatures),
              accountIndex
            )
            try {
              return bytesToBase64(signed.serialize())
            } finally {
              signed.free()
            }
          } catch (error) {
            throw toHardwarePcztError('apply-signatures', error)
          } finally {
            pczt.free()
          }
        })
        break
      }

      // --- Transactions ---
      case 'transaction.getFeeQuote': {
        const { walletId, accountId, accountIndex } =
          payload as RPCSchema['transaction.getFeeQuote']['request']
        const cachedId =
          accountIndex === undefined
            ? accountId
            : wallets.get(walletId)?.accountIdsByHdIndex.get(accountIndex)
        const targetId =
          typeof cachedId === 'number' && Number.isSafeInteger(cachedId) && cachedId >= 0
            ? cachedId
            : await runForWallet(walletId, () =>
                resolveRequestedAccountId(walletId, getWallet(walletId), accountId, accountIndex)
              )
        result = await getFeeQuote(walletId, targetId)
        break
      }
      case 'transaction.send': {
        const {
          walletId,
          accountIndex,
          seedPhrase,
          to,
          amount,
          memo,
          fundingSource: requestedFundingSource,
          marginalFeeZats,
          feeQuoteId,
          approvedFeeZats,
          submissionDeadline,
          checkTransparentSpendability,
          nu8
        } = payload as RPCSchema['transaction.send']['request']
        const approvedTotalFee = parsePositiveZats(
          approvedFeeZats,
          'Invalid approved Zcash transfer fee.'
        )
        result = await runForWallet(walletId, async () => {
          const w = await getBroadcastWallet(walletId)
          const walletNetwork = getWalletNet(walletId)
          if (
            nu8 &&
            (!supportsBonsaiDiscovery(walletNetwork === 'main' ? 'mainnet' : 'testnet') ||
              memo ||
              typeof nu8.max !== 'boolean')
          ) {
            throw new Error('Invalid NU8 payment request')
          }
          const accountId = await resolveRequestedAccountId(walletId, w, undefined, accountIndex)
          const resolvedSeedPhrase = resolveWalletMnemonic(walletId, seedPhrase)
          const credential = sessionCredentials.get(walletId)
          const submit = async (transfer: () => Promise<TransferResult>) => {
            assertPaymentSession(walletId, w, credential)
            assertRheaSwapSubmissionDeadline(submissionDeadline)
            return parseTransferResult(await transfer())
          }

          if (nu8?.kind === 'bonsai') {
            if (
              requestedFundingSource !== 'bonsai' ||
              !isZcashAccountIndex(nu8.receiverIndex) ||
              !isWasmTransferQuoteId(nu8.quoteId)
            ) {
              throw new Error('Invalid Bonsai payment review')
            }
            assertZcashTransferFunding(to, requestedFundingSource)
            const source = await w.bonsai_receive_address(
              accountId,
              resolvedSeedPhrase,
              '',
              nu8.receiverIndex
            )
            if (source !== nu8.sourceAddress) throw new ZcashFeeQuoteExpiredError()
            const amountZats = parsePositiveZats(amount, 'Invalid approved Bonsai amount')
            const value = nu8.max ? undefined : amountZats
            try {
              const quote = await w.bonsai_estimate_transfer(
                accountId,
                nu8.receiverIndex,
                to,
                value,
                DEFAULT_EXPIRY_DELTA_BLOCKS
              )
              if (
                quote.quoteId !== nu8.quoteId ||
                quote.amountZats !== amount ||
                quote.feeZats !== approvedFeeZats
              )
                throw new ZcashFeeQuoteExpiredError()
              await checkBonsaiExpiry(walletId)
              return await submit(() =>
                w.bonsai_transfer(
                  accountId,
                  resolvedSeedPhrase,
                  '',
                  nu8.receiverIndex,
                  to,
                  nu8.quoteId,
                  value,
                  DEFAULT_EXPIRY_DELTA_BLOCKS
                )
              )
            } catch (error) {
              if (error instanceof Error && error.name === 'BonsaiQuoteChanged') {
                throw new ZcashFeeQuoteExpiredError()
              }
              throw error
            }
          }
          const fundingSource = requireTransferFundingSource(requestedFundingSource)
          const approvedQuoteId = nu8?.approvedQuoteId
          if (nu8 && !isWasmTransferQuoteId(approvedQuoteId)) {
            throw new ZcashFeeQuoteExpiredError()
          }
          const outputAddress = getTransferOutputAddress(
            walletId,
            to,
            fundingSource,
            memo,
            Boolean(nu8)
          )
          const memoBytes = memo ? new TextEncoder().encode(memo) : undefined
          const reviewedTransparent = nu8 && fundingSource === 'transparent'

          return runWithFreshCommitmentTrees(
            walletId,
            w,
            async () => {
              const expiryDeltaBlocks = await getOneClickExpiryDeltaBlocks(walletId, w)
              const amountZats = BigInt(amount)
              if (checkTransparentSpendability === true && fundingSource === 'transparent') {
                verifyTransparentSend(await getSummaryOrCached(walletId), accountId, amountZats)
              }
              if (reviewedTransparent) await prepareTransparentHistory(walletId, w)
              const selectedFee = approvedFee(walletId, accountId, marginalFeeZats, feeQuoteId)
              const feeRate = BigInt(selectedFee.marginalFeeZats)
              if (nu8?.max) {
                const { maxAmountZats } = await estimateNativeTransferMaximum(w, {
                  accountId,
                  to: outputAddress,
                  memo: memoBytes,
                  feeRate,
                  fundingSource
                })
                if (maxAmountZats !== amount) {
                  throw new ZcashFeeQuoteExpiredError()
                }
              }
              return submit(async () => {
                const usk = mnemonic_to_spending_key(
                  walletNetwork,
                  resolvedSeedPhrase,
                  '',
                  accountIndex
                )

                try {
                  return await w.oneclick_transfer(
                    accountId,
                    outputAddress,
                    amountZats,
                    usk,
                    fundingSource,
                    memoBytes,
                    feeRate,
                    approvedTotalFee,
                    expiryDeltaBlocks,
                    approvedQuoteId
                  )
                } catch (error) {
                  if (
                    error instanceof Error &&
                    (error.name === 'TransferFeeChanged' || error.name === 'TransferQuoteChanged')
                  ) {
                    throw new ZcashFeeQuoteExpiredError()
                  }
                  throw error
                } finally {
                  try {
                    usk.free()
                  } catch {
                    /* already freed or consumed */
                  }
                }
              })
            },
            { historyPrepared: reviewedTransparent }
          )
        })
        break
      }

      case 'transaction.oneclick_shield': {
        const { walletId, accountIndex, seedPhrase, marginalFeeZats, feeQuoteId } =
          payload as RPCSchema['transaction.oneclick_shield']['request']
        result = await runForWallet(walletId, async () => {
          const w = await getBroadcastWallet(walletId)
          const accountId = await resolveRequestedAccountId(walletId, w, undefined, accountIndex)
          const walletNetwork = getWalletNet(walletId)
          const resolvedSeedPhrase = resolveWalletMnemonic(walletId, seedPhrase)
          const credential = sessionCredentials.get(walletId)

          return runWithFreshCommitmentTrees(walletId, w, async () => {
            const expiryDeltaBlocks = await getOneClickExpiryDeltaBlocks(walletId, w)
            assertPaymentSession(walletId, w, credential)
            const usk = mnemonic_to_spending_key(
              walletNetwork,
              resolvedSeedPhrase,
              '',
              accountIndex
            )
            const seedFp = mnemonic_to_seed_fingerprint(resolvedSeedPhrase, '')
            const saplingKey = usk.to_sapling_proof_generation_key()

            try {
              const selectedFee = approvedFee(walletId, accountId, marginalFeeZats, feeQuoteId)
              const txid = await w.oneclick_pczt_shield_dynamic_fee(
                accountId,
                usk,
                seedFp,
                saplingKey,
                BigInt(selectedFee.marginalFeeZats),
                expiryDeltaBlocks
              )

              console.log('[Worker] One-click shield successful, txid:', txid)
              return txid
            } finally {
              try {
                usk.free()
                seedFp.free()
                saplingKey.free()
              } catch {
                /* already freed */
              }
            }
          })
        })
        break
      }

      case 'transaction.estimateFee': {
        const {
          walletId,
          accountId,
          accountIndex,
          to,
          value,
          memo,
          fundingSource: requestedFundingSource,
          marginalFeeZats,
          feeQuoteId,
          debugRequestId,
          nu8
        } = payload as RPCSchema['transaction.estimateFee']['request']
        const fundingSource = requireTransferFundingSource(requestedFundingSource)
        const estimateFee = () =>
          runForWallet(walletId, async () => {
            const w = getWallet(walletId)
            const outputAddress = getTransferOutputAddress(walletId, to, fundingSource, memo, nu8)
            const targetAccountId = await resolveRequestedAccountId(
              walletId,
              w,
              accountId,
              accountIndex
            )
            const memoBytes = memo ? new TextEncoder().encode(memo) : undefined
            const selectedFee = await estimateFeeSelection(
              walletId,
              targetAccountId,
              marginalFeeZats,
              feeQuoteId
            )
            const estimate = await runWithFreshCommitmentTrees(
              walletId,
              w,
              () =>
                w.estimate_transfer(
                  targetAccountId,
                  outputAddress,
                  BigInt(value),
                  fundingSource,
                  memoBytes,
                  BigInt(selectedFee.marginalFeeZats),
                  DEFAULT_EXPIRY_DELTA_BLOCKS
                ),
              { refreshChainState: false }
            )
            return {
              ...parseTransferEstimate(estimate, selectedFee.marginalFeeZats),
              feeQuote: selectedFee.feeQuote
            }
          })
        result = debugRequestId
          ? await traceDebugStage(debugRequestId, 'worker-wasm-estimate-fee', estimateFee)
          : await estimateFee()
        break
      }

      case 'transaction.estimateMaxTransfer': {
        const {
          walletId,
          accountId,
          to,
          memo,
          fundingSource: requestedFundingSource,
          marginalFeeZats,
          feeQuoteId,
          debugRequestId,
          nu8
        } = payload as RPCSchema['transaction.estimateMaxTransfer']['request']
        const fundingSource = requireTransferFundingSource(requestedFundingSource)
        const estimateMaximum = () =>
          runForWallet(walletId, async () => {
            const w = getWallet(walletId)
            const outputAddress = getTransferOutputAddress(walletId, to, fundingSource, memo, nu8)
            const memoBytes = memo ? new TextEncoder().encode(memo) : undefined
            const selectedFee = await estimateFeeSelection(
              walletId,
              accountId,
              marginalFeeZats,
              feeQuoteId
            )
            const transfer = {
              accountId,
              to: outputAddress,
              memo: memoBytes,
              feeRate: BigInt(selectedFee.marginalFeeZats),
              fundingSource
            } satisfies Parameters<typeof estimateNativeTransferMaximum>[1]
            const estimate = nu8
              ? await runWithFreshCommitmentTrees(
                  walletId,
                  w,
                  () =>
                    quoteNativeTransferMaximum(w, {
                      ...transfer,
                      expiryDeltaBlocks: DEFAULT_EXPIRY_DELTA_BLOCKS
                    }),
                  { refreshChainState: false }
                )
              : await estimateNativeTransferMaximum(w, transfer)
            return {
              ...estimate,
              marginalFeeZats: String(selectedFee.marginalFeeZats),
              feeQuote: selectedFee.feeQuote
            }
          })
        result = debugRequestId
          ? await traceDebugStage(debugRequestId, 'worker-wasm-estimate-maximum', estimateMaximum)
          : await estimateMaximum()
        break
      }

      case 'transaction.estimateShieldFee': {
        const { walletId, accountId, accountIndex, marginalFeeZats, feeQuoteId } =
          payload as RPCSchema['transaction.estimateShieldFee']['request']
        result = await runForWallet(walletId, async () => {
          const w = getWallet(walletId)
          const targetAccountId = await resolveRequestedAccountId(
            walletId,
            w,
            accountId,
            accountIndex
          )
          const selectedFee = await estimateFeeSelection(
            walletId,
            targetAccountId,
            marginalFeeZats,
            feeQuoteId
          )
          const fee = await w.estimate_pczt_shield_fee(
            targetAccountId,
            BigInt(selectedFee.marginalFeeZats)
          )
          return {
            feeZats: fee.toString(),
            marginalFeeZats: String(selectedFee.marginalFeeZats),
            feeQuote: selectedFee.feeQuote
          }
        })
        break
      }

      // --- Message Signing ---
      case 'credential.birthdayQuery':
      case 'credential.birthdayOpen':
      case 'credential.birthdayRegister': {
        const input = payload as RPCSchema[typeof method]['request']
        const credential = 'walletId' in input ? sessionCredentials.get(input.walletId) : null
        const session = 'walletId' in input ? sessionPublicKeys.get(input.walletId) : null
        if (
          'walletId' in input &&
          (!credential ||
            credential.keyDomainId !== input.walletId ||
            credential.globalUnlockEpoch !== input.globalUnlockEpoch ||
            credential.credentialGenerationId !== input.credentialGenerationId ||
            session?.network !== input.network ||
            session.globalUnlockEpoch !== input.globalUnlockEpoch ||
            session.credentialGenerationId !== input.credentialGenerationId)
        )
          throw new Error('Birthday credential unavailable')
        const mnemonic = 'mnemonic' in input ? input.mnemonic : credential?.mnemonic
        if (!mnemonic) throw new Error('Birthday identity unavailable')
        const identity = createBirthdayIdentity(mnemonic, input.network, input.accountIndex)
        if ('record' in input) result = await identity.open(input.record)
        else if ('height' in input) {
          if (
            !credential ||
            session?.accounts.get(input.accountIndex)?.current.address !== identity.address
          ) {
            throw new Error('Birthday account unavailable')
          }
          result = await identity.register(input.height, input.timestamp)
        } else result = identity.query(input.timestamp)
        if ('walletId' in input && sessionCredentials.get(input.walletId) !== credential) {
          throw new Error('Birthday credential changed')
        }
        break
      }
      case 'credential.getBonsaiSigningAddress': {
        const input = payload as RPCSchema['credential.getBonsaiSigningAddress']['request']
        result = getBonsaiSigningAddress(input, sessionPublicKeys.get(input.walletId))
        break
      }
      case 'credential.signBonsaiMessage': {
        const input = payload as RPCSchema['credential.signBonsaiMessage']['request']
        result = signBonsaiMessage(
          input,
          sessionPublicKeys.get(input.walletId),
          sessionCredentials.get(input.walletId)
        )
        break
      }
      case 'message.sign': {
        const { walletId, accountIndex, seedPhrase, message, addressIndex } =
          payload as RPCSchema['message.sign']['request']

        result = await walletOperationQueue.runWithWalletIdentity(walletId, () =>
          signMessageWithTransparent(
            getWalletNet(walletId),
            resolveWalletMnemonic(walletId, seedPhrase),
            accountIndex,
            message,
            addressIndex
          )
        )
        break
      }

      case 'noir-identity.sign': {
        const { walletId, network, globalUnlockEpoch, intent } =
          payload as RPCSchema['noir-identity.sign']['request']
        const session = sessionPublicKeys.get(walletId)
        const credential = sessionCredentials.get(walletId)
        const expected = session?.accounts.get(0)?.legacy.pubkey
        if (
          !session ||
          !credential ||
          !expected ||
          credential.globalUnlockEpoch !== globalUnlockEpoch ||
          credential.keyDomainId !== walletId ||
          session.network !== network ||
          session.globalUnlockEpoch !== globalUnlockEpoch
        ) {
          throw new Error('Noir identity credential is unavailable')
        }
        const message = noirIdentityMessage(intent)
        const seed = mnemonic_to_seed(resolveWalletMnemonic(walletId), '')
        try {
          result = signNoirIdentityMessage(seed, expected, message)
        } finally {
          seed.fill(0)
        }
        break
      }

      // --- Public Key ---
      case 'credential.getPublicKey': {
        const { walletId, network, globalUnlockEpoch, accountIndex, addressIndex } =
          payload as RPCSchema['credential.getPublicKey']['request']
        const session = sessionPublicKeys.get(walletId)
        const keys = session?.accounts.get(accountIndex)
        if (
          !session ||
          !keys ||
          session.network !== network ||
          session.globalUnlockEpoch !== globalUnlockEpoch
        ) {
          throw new Error('Zcash public key is unavailable for this account and network')
        }
        if (
          addressIndex !== undefined &&
          addressIndex !== 0 &&
          addressIndex !== keys.transparentAddressIndex
        ) {
          throw new Error('Invalid transparent address index')
        }
        result = addressIndex === 0 ? keys.legacy : keys.current
        break
      }

      default:
        throw new Error(`Unknown method: ${method}`)
    }

    const response: RPCResponse<any> = { id, method, result }
    if (method === 'wallet.dbToBytes') {
      const chunks = result as RPCSchema['wallet.dbToBytes']['response']
      const buffers = chunks.map(chunk => {
        if (!(chunk.buffer instanceof ArrayBuffer)) {
          throw new Error('Wallet snapshot must use transferable ArrayBuffers')
        }
        return chunk.buffer
      })
      self.postMessage(response, { transfer: [...new Set(buffers)] })
    } else {
      self.postMessage(response)
    }
  } catch (error) {
    if (votingRequest) {
      const votingCode = getVotingErrorCode(error)
      const code = votingCode ?? (error instanceof TimeoutError ? 'TIMEOUT' : 'UNKNOWN')
      originalConsoleError(
        `[Zcash Voting] Worker failed method=${method} stage=${votingStage} code=${code}`,
        error
      )
      if (votingCode) {
        self.postMessage({ id, method, error: votingCode })
        return
      }
    } else if (error instanceof ZcashSyncRequiredError) {
      console.info(`[Worker] ${method} waiting for Zcash sync`)
    } else {
      console.error(`[Worker] Error handling ${method}:`, error)
    }
    let errorMessage = 'Unknown worker error'
    if (error) {
      if (typeof error === 'string') {
        errorMessage = error
      } else if (error instanceof Error) {
        errorMessage = error.message
      } else if (typeof error === 'object') {
        errorMessage = error.toString()
        try {
          const serialized = JSON.stringify(error)
          if (serialized && serialized !== '{}') {
            errorMessage = serialized
          }
        } catch {
          /* ignore */
        }
      }
    }
    // Send error response
    const response: RPCResponse<any> = {
      id,
      method,
      error: errorMessage,
      ...(error instanceof TimeoutError ||
      isZcashPreBroadcastError(error) ||
      isTransactionSubmissionUnknown(error)
        ? encodeWorkerRpcError(error)
        : {})
    }
    self.postMessage(response)
  } finally {
    endSend?.()
    activeWalletId = undefined
  }
})

console.log('[Worker] Setup complete')
