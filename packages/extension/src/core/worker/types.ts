/**
 * RPC Message Types for Zcash Worker
 */

import type { FundingSource, Network, ZcashBalance } from '@/types'
import type {
  TransferEstimate,
  TransferResult,
  WasmTransferQuoteId
} from '@/core/zcash/transfer-result'
import type { FeeQuote, QuotedFeeEstimate } from '@/config/fee'
import type { ZeroIndexerOptions } from '@/core/zcash/zero-indexer'
import type { BirthdayProof, BirthdayRecord } from '@/core/zcash/birthday-record'
import type {
  BonsaiDiscovery,
  BonsaiDiscoveryCheckpoint,
  BonsaiReceiverBalance,
  BonsaiStatus,
  BonsaiTransferQuote
} from '@/core/zcash/bonsai'
import type { WorkerRpcErrorResponse } from './rpc-errors'
import type {
  BallotDecision,
  PreparedVotingRound,
  VotingActionResult,
  VotingDiscovery,
  VotingEligibility,
  VotingErrorCode,
  VotingProposal,
  VotingRoundPhase,
  VotingRoundStatus
} from '@/core/zcash/voting-types'

export type {
  BallotDecision,
  BonsaiDiscovery,
  BonsaiDiscoveryCheckpoint,
  BonsaiTransferQuote,
  VotingDiscovery,
  VotingEligibility,
  VotingErrorCode,
  VotingProposal,
  VotingRoundPhase,
  VotingRoundStatus
}

interface TransparentHistorySliceResult {
  state: 'drained' | 'more' | 'retry' | 'cancelled' | 'busy'
  pending: boolean
  walletChanged: boolean
  nextEligibleHeight?: number
  retryAfterMs?: number
}

/**
 * All wallet.* RPCs require walletId to route to the correct WebWallet instance.
 */
export interface ZcashTransactionContext {
  accountKey: string
  transactionId: string
}

interface WalletRouted {
  walletId: string
}

export type BirthdayIdentity = { network: Network; accountIndex: number } & (
  | { mnemonic: string }
  | { walletId: string; globalUnlockEpoch: string; credentialGenerationId: string }
)

export interface WalletSummaryOptions {
  allowDuringSync?: boolean
  requireFresh?: boolean
}

export interface JournalReplayOptions {
  /** Finish applying completed batches before persisting an interrupted sync. */
  allowAfterAbort?: boolean
  debugRequestId?: string
}

export interface WalletSnapshotOptions {
  allowDuringSyncSession?: boolean
  requireWrite?: boolean
  debugRequestId?: string
}

export interface SyncOwner {
  ownerId: string
  ownerStartedAt: number
}

export type JournalSyncBatchResult =
  | { rangeStart: number; rangeEnd: number; journalSize: number }
  | SyncBatchStatus
  | 'checkpoint-failed'

type SyncBatchStatus =
  | 'interrupted'
  | 'refresh-interrupted'
  | 'checkpoint-required'
  | 'rewound'
  | null

/**
 * A PCZT prepared for hardware signing. `full` keeps the prover-only data
 * (witnesses) and stays in the wallet; `redacted` is stripped down for QR
 * transport to the signer and is merged back with `full` after signing.
 */
export interface HardwarePcztPair {
  full: string // base64 serialized full PCZT (kept by the wallet)
  redacted: string // base64 serialized redacted PCZT (sent to the signer)
  ledgerDisplayAddress?: string
}

export interface LedgerSigningPayload {
  transaction: unknown
  orchardSignatureIndices: number[]
  ironwoodSignatureIndices: number[]
}

export interface LedgerPcztSignatures {
  orchard: Array<{ spendAuthSig: string }>
  transparentInputSigs: string[]
  ironwood: Array<{ spendAuthSig: string }>
}

export interface MaxTransferEstimate {
  maxAmountZats: string
  feeZats: string
  marginalFeeZats: string
  feeQuote: FeeQuote
  quoteId?: WasmTransferQuoteId
}

export interface ZcashCredentialCapsule {
  readonly schemaVersion: 1
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly iv: Uint8Array
  readonly ciphertext: Uint8Array
}

export type WasmUnifiedAddresses = {
  full_unified: string
  unified: string
  orchard?: string
  sapling?: string
  sapling_zs?: string
  bonsai?: string
  transparent?: string | null
  address_index?: number | null
}

export interface RPCSchema {
  'credential.preparePublicKeys': {
    request: RPCSchema['credential.bind']['request'] & {
      network: Network
      accountIndexes: readonly number[]
    }
    response: true
  }
  'credential.bind': {
    request: {
      walletId: string
      keyDomainId: string
      credentialGenerationId: string
      globalUnlockEpoch: string
      masterKey: CryptoKey
      capsule: ZcashCredentialCapsule
    }
    response: true
  }
  'credential.getState': {
    request: {
      walletId: string
      keyDomainId: string
      credentialGenerationId: string
      globalUnlockEpoch: string
    }
    response: 'locked' | 'unlocked'
  }
  'credential.getBonsaiReceiveAddresses': {
    request: WalletRouted & { network: Network; globalUnlockEpoch: string; requestId: string }
    response: { walletId: string; accountIndex: number; bonsai: string }[]
  }
  'credential.cancelBonsaiReceiveAddresses': {
    request: WalletRouted & { requestId: string }
    response: true
  }
  'credential.birthdayQuery': {
    request: BirthdayIdentity & { timestamp: number }
    response: BirthdayProof
  }
  'credential.birthdayOpen': {
    request: BirthdayIdentity & { record: BirthdayRecord }
    response: number
  }
  'credential.birthdayRegister': {
    request: Extract<BirthdayIdentity, WalletRouted> & { timestamp: number; height: number }
    response: BirthdayRecord
  }
  'credential.getBonsaiSigningAddress': {
    request: WalletRouted & {
      network: Network
      accountIndex: number
      globalUnlockEpoch: string
      credentialGenerationId: string
    }
    response: string
  }
  'credential.signBonsaiMessage': {
    request: RPCSchema['credential.getBonsaiSigningAddress']['request'] & {
      message: string
      expectedAddress: string
    }
    response: RPCSchema['message.sign']['response']
  }
  'credential.getBonsaiAccountPage': {
    request: WalletRouted & {
      accountId: number
      startIndex: number
      checkpoint?: BonsaiDiscoveryCheckpoint
    }
    response: BonsaiDiscovery
  }
  'credential.quoteBonsaiTransfer': {
    request: WalletRouted & {
      accountId: number
      accountIndex: number
      receiverIndex: number
      to: string
      amountZats?: string
    }
    response: BonsaiTransferQuote
  }
  'credential.lockAll': {
    request: { globalUnlockEpoch: string }
    response: true
  }
  'wallet.exportViewingKey': {
    request: { walletId: string; network: Network } & (
      | {
          accountIndex: number
          keyDomainId: string
          credentialGenerationId: string
          globalUnlockEpoch: string
          masterKey: CryptoKey
          capsule: ZcashCredentialCapsule
        }
      | { ufvk: string }
    )
    response: string
  }

  init: {
    request: {
      walletId: string
      network: Network
      lightwalletdUrl: string
      lightwalletdFallbackUrls?: readonly string[]
      compactBlockCdn?: { baseUrl: string } | null
      zeroIndexerOptions?: ZeroIndexerOptions | null
      dbBytes?: Uint8Array
      dbKey?: string
      syncRecovery?: boolean
    }
    response: boolean | 'empty'
  }

  'zeroIndexer.setOptions': {
    request: { network: Network; options: ZeroIndexerOptions | null }
    response: true
  }

  'mnemonic.validate': {
    request: { phrase: string }
    response: boolean
  }
  'mnemonic.toAddresses': {
    request: { phrase: string; accountIndex: number; network: Network }
    response: WasmUnifiedAddresses & { transparent: string }
  }

  // Wallet Operations
  'wallet.createAccount': {
    request: WalletRouted & {
      seedPhrase: string
      accountIndex: number
      birthdayHeight?: number
    }
    response: number // accountId
  }
  'wallet.createAccountFromSession': {
    request: WalletRouted & {
      accountIndex: number
      birthdayHeight?: number
    }
    response: number
  }
  'wallet.getSessionAddresses': {
    request: WalletRouted & { accountIndex: number; network: Network }
    response: WasmUnifiedAddresses & { transparent: string }
  }
  'wallet.getAccountIds': {
    request: WalletRouted
    response: number[]
  }
  'wallet.getBonsaiBalance': {
    request: { walletId: string; address: string }
    response: BonsaiReceiverBalance
  }
  'wallet.getBonsaiStatus': {
    request: WalletRouted
    response: BonsaiStatus
  }
  'wallet.getAccountHdIndex': {
    request: WalletRouted & { accountId: number }
    response: number | null
  }
  'wallet.reset': {
    request: { walletId?: string; syncRecovery?: { network: Network; lightwalletdUrl: string } }
    response: boolean
  }
  'wallet.getBalance': {
    request: WalletRouted & { accountId: number }
    response: ZcashBalance
  }
  'wallet.getUnifiedAddresses': {
    request: WalletRouted & { accountId: number }
    response: WasmUnifiedAddresses
  }
  'wallet.getNextShieldedAddress': {
    request: WalletRouted & { accountId: number }
    response: WasmUnifiedAddresses
  }
  'wallet.getTransactionHistory': {
    request: WalletRouted & { accountId: number }
    response: WasmTransactionEntry[]
  }
  'wallet.getWalletSummary': {
    request: WalletRouted & WalletSummaryOptions
    response: {
      account_balances: Record<string, any>
      chain_tip_height: number
      fully_scanned_height: number
      progress_height: number
      next_sapling_subtree_index: number
    } | null
  }
  'wallet.syncNextBatch': {
    request: WalletRouted & { batchSize?: number }
    response: boolean
  }
  'wallet.getLatestBlock': {
    request: WalletRouted
    response: number
  }
  'wallet.getAccountBirthday': {
    request: WalletRouted & { accountId: number }
    response: number
  }
  'wallet.dbToBytes': {
    request: WalletRouted
    // Owned buffers are transferred to the host for IndexedDB chunked storage.
    response: Uint8Array[]
  }
  'wallet.persistDb': {
    request: WalletRouted & WalletSnapshotOptions & { key: string }
    response: boolean
  }
  'wallet.commitSyncCheckpoint': {
    request: WalletRouted & SyncOwner & { network: Network }
    response: number
  }
  'wallet.prepareSyncBatch': {
    request: WalletRouted & { batchId: string; batchSize?: number; refresh?: boolean }
    response: Uint8Array | SyncBatchStatus
  }
  'wallet.prepareSyncBatchWithJournal': {
    request: WalletRouted &
      SyncOwner & {
        batchId: string
        batchSize?: number
        network?: string
        journalWalletId?: string
        refresh?: boolean
      }
    response: JournalSyncBatchResult
  }
  'wallet.interruptSyncBatch': {
    request: WalletRouted & SyncOwner & { batchId: string }
    response: boolean
  }
  'wallet.syncSessionSetup': {
    request: WalletRouted
    response: boolean
  }
  'wallet.replayJournalEntries': {
    request: WalletRouted &
      (
        | (JournalReplayOptions & { network: string; journalWalletId: string })
        | { entries: Uint8Array[]; debugRequestId?: string }
      )
    response: number
  }
  'wallet.processTransparentHistory': {
    request: WalletRouted & { sliceId: string }
    response: TransparentHistorySliceResult
  }
  'wallet.cancelTransparentHistory': {
    request: WalletRouted & { sliceId: string }
    response: boolean
  }
  'wallet.beginSyncSession': {
    request: WalletRouted & SyncOwner
    response: boolean
  }
  'wallet.endSyncSession': {
    request: WalletRouted & SyncOwner
    response: boolean
  }
  'wallet.markDirty': {
    request: WalletRouted
    response: boolean
  }
  'worker.recreate': {
    request: WalletRouted
    response: boolean
  }
  'wallet.reload': {
    request: WalletRouted & {
      network: Network
      lightwalletdUrl: string
      lightwalletdFallbackUrls?: readonly string[]
      compactBlockCdn?: { baseUrl: string } | null
      dbKey?: string
      recreateWorker?: boolean
      resetWallet?: boolean
      syncRecovery?: boolean
      requireSnapshot?: boolean
    }
    response: { generation: number }
  }
  'wallet.reconcile': {
    request: WalletRouted & { ownerId: string; ownerStartedAt: number; force?: boolean }
    response: boolean
  }

  // Hardware wallet (watch-only UFVK account + external PCZT signing).
  // PCZT bytes travel as base64: chrome.runtime.sendMessage JSON-serializes
  // payloads, which corrupts Uint8Array.
  'wallet.createAccountUfvk': {
    request: WalletRouted & {
      accountName: string
      ufvk: string
      seedFingerprintHex: string // 32-byte ZIP-32 seed fingerprint, hex encoded
      accountHdIndex: number
      keySource: 'keystone' | 'ledger'
      birthdayHeight?: number
    }
    response: number // accountId
  }
  'pczt.create': {
    request: WalletRouted & {
      accountId: number
      to: string
      amount: string // zatoshis
      memo?: string
      marginalFeeZats?: number
      feeQuoteId?: string
      signer?: 'keystone' | 'ledger'
      fundingSource?: FundingSource
    }
    response: HardwarePcztPair
  }
  'pczt.shieldCreate': {
    request: WalletRouted & { accountId: number; marginalFeeZats?: number; feeQuoteId?: string }
    response: HardwarePcztPair
  }
  'pczt.proveSend': {
    request: WalletRouted & {
      fullBase64: string
      signedBase64: string
      submissionDeadline?: number
    }
    response: string // txid
  }
  'pczt.ledgerPayload': {
    request: WalletRouted & { redactedBase64: string; accountIndex: number }
    response: LedgerSigningPayload
  }
  'pczt.applyLedgerSignatures': {
    request: WalletRouted & {
      redactedBase64: string
      accountIndex: number
      signatures: LedgerPcztSignatures
    }
    response: string
  }

  // Transactions (unified software-wallet flow)
  'transaction.send': {
    request: WalletRouted & {
      accountIndex: number
      seedPhrase?: string
      to: string
      amount: string
      memo?: string
      fundingSource?: FundingSource
      approvedFeeZats: string
      submissionDeadline?: number
      checkTransparentSpendability?: boolean
      nu8?:
        | {
            kind: 'bonsai'
            receiverIndex: number
            sourceAddress: string
            quoteId: string
            max: boolean
          }
        | { kind: 'native'; max: boolean; approvedQuoteId: WasmTransferQuoteId }
      /** ZIP-317 marginal fee per action (zatoshis); defaults to standard. */
      marginalFeeZats?: number
      feeQuoteId?: string
    }
    response: TransferResult
  }

  'transaction.oneclick_shield': {
    request: WalletRouted & {
      accountIndex: number
      seedPhrase?: string
      marginalFeeZats?: number
      feeQuoteId?: string
    }
    response: string // txid
  }

  // Fee estimation (read-only PCZT simulation, no signing key required)
  'transaction.getFeeQuote': {
    request: WalletRouted & { accountId?: number; accountIndex?: number }
    response: FeeQuote
  }
  'transaction.estimateFee': {
    request: WalletRouted & {
      accountId?: number
      /** Explicit HD account binding for approval requests. */
      accountIndex?: number
      to: string
      value: string // zatoshis
      memo?: string
      fundingSource?: FundingSource
      marginalFeeZats?: number
      feeQuoteId?: string
      debugRequestId?: string
      nu8?: true
    }
    response: TransferEstimate & { feeQuote: FeeQuote }
  }

  'transaction.estimateMaxTransfer': {
    request: WalletRouted & {
      accountId: number
      to: string
      memo?: string
      fundingSource?: FundingSource
      marginalFeeZats?: number
      feeQuoteId?: string
      debugRequestId?: string
      nu8?: true
    }
    response: MaxTransferEstimate
  }

  'transaction.estimateShieldFee': {
    request: WalletRouted & {
      accountId?: number
      /** Explicit HD account binding for approval requests. */
      accountIndex?: number
      marginalFeeZats?: number
      feeQuoteId?: string
    }
    response: QuotedFeeEstimate
  }

  'voting.discoverRounds': {
    request: WalletRouted & { accountId: number }
    response: VotingDiscovery
  }
  'voting.checkEligibility': {
    request: WalletRouted & { accountId: number; roundId: string }
    response: VotingEligibility
  }
  'voting.roundStatus': {
    request: WalletRouted & { accountId: number; roundId: string }
    response: VotingRoundStatus
  }
  'voting.prepareRound': {
    request: WalletRouted & { accountId: number; roundId: string }
    response: PreparedVotingRound
  }
  'voting.roundProposals': {
    request: WalletRouted & { accountId: number; roundId: string }
    response: VotingProposal[]
  }
  'voting.submitDelegation': {
    request: WalletRouted & {
      accountId: number
      roundId: string
      retryRejected?: boolean
      credentialGenerationId: string
      globalUnlockEpoch: string
      progressId?: string
    }
    response: VotingActionResult
  }
  'voting.submitBallot': {
    request: WalletRouted & {
      accountId: number
      roundId: string
      decisions: BallotDecision[]
      progressId?: string
    }
    response: VotingActionResult
  }
  'voting.resumeRound': {
    request: WalletRouted & { accountId: number; roundId: string; progressId?: string }
    response: VotingActionResult
  }

  // Message Signing
  'message.sign': {
    request: {
      walletId: string
      accountIndex: number
      seedPhrase?: string
      message: string
      addressIndex?: number
    }
    response: {
      signature: string
      pubkey: string
      address: string
    }
  }

  'noir-identity.sign': {
    request: WalletRouted & {
      network: Network
      globalUnlockEpoch: string
      intent:
        | { kind: 'login'; time: number }
        | { kind: 'binding'; time: number; itemsHash: string }
        | {
            kind: 'withdrawal'
            time: number
            idempotency_key: string
            chain: string
            token: string
            recipient: string
            amount: string
            asset_id?: string
          }
        | {
            kind: 'gas'
            time: number
            idempotency_key: string
            chain: string
            recipient: string
            amount: string
          }
        | {
            kind: 'merge'
            time: number
            idempotency_key: string
            from: readonly { family: 'zec' | 'evm' | 'solana' | 'near'; address: string }[]
            to: { family: 'zec' | 'evm' | 'solana' | 'near'; address: string }
          }
        | {
            kind: 'bind-address'
            time: number
            base: string
            family: 'zec'
            address: string
          }
    }
    response: { address: string; signature: string }
  }

  // Public Key
  'credential.getPublicKey': {
    request: WalletRouted & {
      network: Network
      globalUnlockEpoch: string
      accountIndex: number
      addressIndex?: number
    }
    response: {
      pubkey: string
      address: string
    }
  }
}

export interface WasmTransactionEntry {
  txid: number[]
  kind: string
  amount_zatoshis: number
  funding_source?: 'transparent' | 'shielded'
  transparent_received_zatoshis?: number
  fee_zatoshis: number | null
  mined_height: number | null
  expiry_height?: number | null
  status: string
  timestamp: number | null
  memo: string | null
}

export type RPCMethod = keyof RPCSchema
export type VotingMethod = Extract<RPCMethod, `voting.${string}`>

export interface RPCRequest<M extends RPCMethod> {
  id: string
  method: M
  payload: RPCSchema[M]['request']
}

export interface RPCResponse<M extends RPCMethod> extends Partial<WorkerRpcErrorResponse> {
  id: string
  method: M
  result?: RPCSchema[M]['response']
}
