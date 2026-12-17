/**
 * Global wallet configuration
 */

export const ZEC_DECIMALS = 8
export const ZCASH_CONFIRMATIONS = 3
export const ZCASH_INCOMING_ACTIVITY_CONFIRMATIONS = 10
export const SHIELDING_THRESHOLD_ZATOSHIS = 100_000
export const MNEMONIC_WORD_COUNTS = [12, 24] as const
export type MnemonicWordCount = (typeof MNEMONIC_WORD_COUNTS)[number]

/**
 * Applies only when a password is created or changed. Existing V1 passwords
 * must remain byte-for-byte compatible and are never rejected by this policy.
 */
export const PASSWORD_POLICY = Object.freeze({
  MIN_LENGTH: 8,
  MAX_LENGTH: 64
})

export function isMnemonicWordCount(value: number): value is MnemonicWordCount {
  return MNEMONIC_WORD_COUNTS.some(wordCount => wordCount === value)
}

/**
 * HD account index reserved for privacy-preserving message signing.
 * Derives from m/44'/133'/2147483647'/0/0 — cryptographically unlinkable
 * to the user's main transparent address at m/44'/133'/0'/0/0.
 */
export const SIGNING_ACCOUNT_INDEX = 2147483647

const MAX_BLOCKING_WAIT_MS = 10 * 60 * 1000

export const WALLET_CONFIG = {
  /** Default BIP-39 mnemonic word count */
  MNEMONIC_LENGTH: 24 as MnemonicWordCount,
  /** Balance queries use the same depth as WASM input selection. */
  WASM_CONFIRMATIONS_POLICY: {
    trusted: ZCASH_CONFIRMATIONS,
    untrusted: ZCASH_CONFIRMATIONS
  },
  /** Minimum meaningful balance (10,000 Zatoshis) */
  DUST_THRESHOLD: 0.0001,
  /** Minimum confirmed transparent balance accepted by the WASM shielding proposal */
  SHIELDING_THRESHOLD: SHIELDING_THRESHOLD_ZATOSHIS / 10 ** ZEC_DECIMALS,

  SECURITY: {
    MIN_PASSWORD_LENGTH: PASSWORD_POLICY.MIN_LENGTH,
    MAX_PASSWORD_LENGTH: PASSWORD_POLICY.MAX_LENGTH,
    /** Brute-force protection: lock wallet after repeated failures */
    LOGIN_ATTEMPTS: {
      MAX_ATTEMPTS: 5,
      LOCKOUT_DURATION_MS: 5 * 60 * 1000
    },

    /** Idle-based auto lock: locks wallet after user inactivity */
    AUTO_LOCK: {
      DEFAULT_MS: 15 * 60 * 1000,
      OPTIONS: [
        { value: 1 * 60 * 1000, label: '1 minute' },
        { value: 5 * 60 * 1000, label: '5 minutes' },
        { value: 15 * 60 * 1000, label: '15 minutes' },
        { value: 30 * 60 * 1000, label: '30 minutes' },
        { value: 60 * 60 * 1000, label: '1 hour' },
        { value: 4 * 60 * 60 * 1000, label: '4 hours' }
      ] as const
    }
  },

  /**
   * A task whose next scheduled step runs this late pauses until the user continues it or returns
   * it to Shield. Under 2 minutes a healthy wallet would pause itself; past an hour the approved
   * plan is stale. There is no "never".
   */
  TASK_PAUSE_AFTER: {
    DEFAULT_MS: 5 * 60 * 1000,
    OPTIONS: [
      { value: 2 * 60 * 1000, label: '2 minutes' },
      { value: 5 * 60 * 1000, label: '5 minutes' },
      { value: 10 * 60 * 1000, label: '10 minutes' },
      { value: 15 * 60 * 1000, label: '15 minutes' },
      { value: 30 * 60 * 1000, label: '30 minutes' },
      { value: 60 * 60 * 1000, label: '1 hour' }
    ] as const
  },

  /** On-chain transaction confirmation monitor (via self-hosted node RPC) */
  ZCASH_TX_MONITOR: {
    TX_MONITOR_POLL_MS: 20_000,
    TIMEOUT_MS: 30 * 60 * 1000,
    /** Blocks past a tx's expiry height before declaring it expired. Absorbs the
     *  chain-tip skew between send-time capture and the monitor's own polling. */
    EXPIRY_BUFFER_BLOCKS: 1
  },

  /**
   * Blockchain sync configuration.
   * WASM `sync_next_batch(batch_size)` syncs in incremental batches.
   * Each batch is a checkpoint where user operations can take priority.
   */
  SYNC: {
    MEMPOOL_RECEIVES: true,
    BATCH_MAX_BLOCKS: 100,
    SCAN_BATCH_MIN_BLOCKS: 50,
    SCAN_BATCH_MAX_BLOCKS: 5000,
    SCAN_TARGET_BATCHES: 10,
    /** Per catch-up session the subtree-root / chain-tip / transparent-UTXO setup
     *  runs once (sync_session_setup), saving ~3.9s of network round-trips per
     *  batch. We still re-run it every N batches so a long-running session keeps
     *  advancing toward the live tip and refreshes transparent UTXOs. */
    SESSION_SETUP_REFRESH_EVERY_N_BATCHES: 20,
    /** Base interval for background chain-tip probes (minutes) */
    BACKGROUND_POLL_MINUTES: 0.5,
    BACKGROUND_POLL_MAX_BACKOFF_MINUTES: 2,
    BACKGROUND_MIN_GAP_BLOCKS: 4,
    UNMINED_RECEIVE_SYNC_MS: 10 * 60 * 1000,
    ROUTINE_MAX_LAG_MS: 5 * 60 * 1000,
    ROUTINE_TIP_CACHE_MS: 15_000,
    BACKGROUND_SYNC_BUDGET_MS: 90 * 1000,
    BACKGROUND_SILENT_SYNC_MAX_BLOCKS: 10,
    /** Minimum age of cached wallet state before a dApp balance read requests a sync */
    DAPP_BALANCE_SYNC_STALE_MS: 30 * 1000,
    /** Max wait for stuck sync reset and tx pre-flight sync idle (ms) */
    MAX_BLOCKING_WAIT_MS,
    /** Max number of WebWallet instances kept in memory (LRU eviction for idle ones) */
    MAX_WALLET_INSTANCES: 3,
    /** Within this many blocks of chain tip, sync runs silently without UI progress */
    SILENT_SYNC_THRESHOLD_BLOCKS: 2,
    /** Max wait for WASM init + unlock restore before sync scheduler retries */
    INIT_READY_TIMEOUT_MS: 120_000,
    /** Delay before retrying sync when wallet init is not ready */
    INIT_RETRY_DELAY_MS: 5_000,
    /** Refresh WASM fully_scanned_height for progress/checkpoint every N batches */
    SUMMARY_REFRESH_EVERY_N_BATCHES: 3,
    /** Backoff delays between offscreen RPC retries (ms) */
    OFFSCREEN_RPC_RETRY_DELAYS_MS: [200, 400, 800] as const,
    /** Wallet reload / reconcile timeout (ms) */
    RELOAD_TIMEOUT_MS: 120_000,
    /** Orphan offscreen sync session / pending init TTL (ms) */
    ORPHAN_SESSION_TTL_MS: 90_000,
    /** No-progress sync loop attempts before partial stop */
    REORG_STALL_MAX_ATTEMPTS: 5,
    /** Soft timeout for the SDK syncNextBatch fallback (journal queue drained but
     *  chain tip advanced mid-session). The underlying WASM_HEAVY RPC only trips
     *  at 30min; this bounds the hang so we can force-recreate the stuck worker
     *  and stop as partial, letting the next session rescan the tail. */
    FALLBACK_SYNC_TIMEOUT_MS: 90_000,
    /** Per-method RPC timeouts — WASM heavy ops use long timeouts due to single-thread Worker queue */
    RPC_TIMEOUT_MS: {
      LIGHT: 60_000,
      MEDIUM: 3 * 60 * 1000,
      WASM_HEAVY: 30 * 60 * 1000,
      TRANSACTION: MAX_BLOCKING_WAIT_MS
    }
  }
} as const

export type AutoLockMs = (typeof WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS)[number]['value']
export type TaskPauseAfterMs = (typeof WALLET_CONFIG.TASK_PAUSE_AFTER.OPTIONS)[number]['value']
