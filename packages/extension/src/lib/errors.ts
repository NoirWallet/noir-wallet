/**
 * Centralized error classification and user-friendly message mapping.
 *
 * Raw errors from WASM/gRPC/Worker are matched against patterns and
 * converted to actionable messages the user can understand.
 */
import { isWalletSnapshotIntegrityError } from './wallet-snapshot-errors'
import { sanitizeDiagnosticMessage } from './logger'
import { classifyRequestFailure } from './fetch/errors'
import { readNearBalanceShortage } from '@/core/chains/near/balance-shortage'
import { formatInsufficientBalance } from './format'
import { LEDGER_CONFIRMATION_TIMED_OUT, SIGNING_REVIEW_EXPIRED } from './signing-timeout'

export const NO_SWAP_ROUTE_NOTICE = 'No route found. Try a different amount or token.'

export const WALLET_SNAPSHOT_RECOVERY_MESSAGE =
  'Wallet data needs to be resynced before sending again.'

export function getErrorCause(error: unknown): unknown {
  return error instanceof Error ? (error.cause ?? error) : error
}

export function getResponseErrorMessage(response: unknown): string | undefined {
  if (
    typeof response !== 'object' ||
    response === null ||
    Array.isArray(response) ||
    !('error' in response)
  )
    return undefined
  return typeof response.error === 'string' ? response.error : undefined
}

export function isWalletSnapshotRecoveryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (message === WALLET_SNAPSHOT_RECOVERY_MESSAGE) return true
  const prefix = `${WALLET_SNAPSHOT_RECOVERY_MESSAGE}\n\nOriginal error: `
  return isWalletSnapshotIntegrityError(
    message.startsWith(prefix) ? message.slice(prefix.length) : message
  )
}

interface ErrorMapping {
  pattern: RegExp
  message: string
  retryable: boolean
  balanceAsset?: 'source' | 'fee'
}

export interface ErrorBalanceSymbols {
  readonly source?: string
  readonly fee?: string
}

export class InsufficientBalanceError extends Error {
  constructor(symbol?: string) {
    super(formatInsufficientBalance(symbol))
    this.name = 'InsufficientBalanceError'
  }
}

const RPC_ENDPOINT_ERROR_PATTERN =
  /grpc|StatusCode::|UNAVAILABLE|transport error|connect error|deadline exceeded|fetch.*failed|network.*error|ERR_NETWORK|net::ERR_|ECONNREFUSED|ENOTFOUND|ECONNRESET|rate.?limit|InvalidContentType|invalid content type|MalformedResponse|malformed response|Failed to resolve chain height from network|HTTP\s+(?:408|425|429|5\d{2})\b/i
const LOCAL_WALLET_RPC_ERROR_PATTERN =
  /Offscreen RPC|Worker RPC|Worker crashed|Worker not initialized|SYNC_BUSY|STALE_WALLET_RPC|WALLET_DIRTY/i
const WALLET_LOCKED_ERROR_PATTERN = /Wallet is locked|Wallet not unlocked|Wallet locked/i

export function isWalletLockedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return WALLET_LOCKED_ERROR_PATTERN.test(message)
}

export function isRpcEndpointError(error: unknown): boolean {
  if (classifyRequestFailure(error)) return false
  const message = error instanceof Error ? error.message : String(error)
  if (LOCAL_WALLET_RPC_ERROR_PATTERN.test(message)) return false
  return RPC_ENDPOINT_ERROR_PATTERN.test(message) || /\b(?:request )?timed? ?out\b/i.test(message)
}

const ERROR_MAPPINGS: ErrorMapping[] = [
  {
    pattern:
      /^(?:Ledger request expired\. Review this action again\.|Ledger confirmation timed out\. Finish or reject the request on your Ledger, then review this action again\.)$/,
    message: LEDGER_CONFIRMATION_TIMED_OUT,
    retryable: false
  },
  {
    pattern:
      /^(?:Signing request expired|NEAR signing request expired|The NEAR signing request expired|The Solana signing request expired|RHEA Swap review is unavailable or expired|RHEA Swap review is expired|The review expired\. Review this action again\.)$/,
    message: SIGNING_REVIEW_EXPIRED,
    retryable: false
  },
  {
    pattern: /Unable to confirm NU8 activation/i,
    message: 'Zcash RPC providers could not verify NU8 activation. Try again later.',
    retryable: true
  },
  {
    pattern: /IncompatibleTxVersion\(/i,
    message: 'The transaction version is incompatible with the current Zcash network upgrade.',
    retryable: false
  },
  {
    pattern: /^Swap review is unavailable\. Review the Swap again\.$/i,
    message: 'Get a new quote and review it again.',
    retryable: true
  },
  {
    pattern: /EVM transaction failed simulation/i,
    message: 'Check the amount and transaction details before continuing.',
    retryable: false
  },

  // --- Swap routing ---
  {
    pattern: /RHEA Swap quote expired/i,
    message: 'Quote expired. Get a new quote.',
    retryable: false
  },
  {
    pattern: /minimum (?:swap )?amount|amount.*(?:below|less than).*minimum/i,
    message: 'Try a larger amount.',
    retryable: false
  },
  {
    pattern:
      /no liquidity|no (?:swap )?route|route not found|failed to find.*route|token .*not found on chain|token .*not supported by 1click|unsupported (?:destination )?token|quoting for this pair is not available/i,
    message: NO_SWAP_ROUTE_NOTICE,
    retryable: false
  },
  {
    pattern: /1click upstream|swap provider.*unavailable|quote endpoint.*unavailable/i,
    message: 'Try again in a moment.',
    retryable: true
  },

  // --- WASM / Worker ---
  {
    pattern: /Worker crashed|Worker not initialized|Offscreen RPC failed after|WASM.*panic/i,
    message: 'Close and reopen your wallet to continue.',
    retryable: false
  },
  {
    pattern: /Web Worker is not supported/i,
    message: 'Your browser does not support this feature.',
    retryable: false
  },
  {
    pattern:
      /^Wallet sync (?:did not stop before (?:account )?removal|is still running\. Please try again\.)$/i,
    message: 'Wallet sync is still running. Please try again.',
    retryable: true
  },
  {
    pattern: /SYNC_BUSY|wallet sync in progress|wallet reload in progress/i,
    message: 'Wallet is syncing. Please try again after sync completes.',
    retryable: true
  },
  {
    pattern: /STALE_WALLET_RPC|^Wallet changed or (?:was removed|locked)\. Please try again\./i,
    message: 'Check your selected wallet and try again.',
    retryable: true
  },

  // --- Authentication / Account ---
  {
    pattern: /^Backup words do not match this wallet\./i,
    message: 'Backup words do not match this wallet. View your secret phrase and try again.',
    retryable: false
  },
  {
    pattern: /^Unable to verify this wallet backup\./i,
    message: "Unlock and view this wallet's secret phrase before verifying its backup.",
    retryable: false
  },
  {
    pattern: /Incorrect password|Current password is incorrect|Invalid password/i,
    message: 'Incorrect password. Please try again.',
    retryable: false
  },
  {
    pattern: /Invalid (?:seed|recovery) phrase/i,
    message: 'Invalid recovery phrase. Please check and try again.',
    retryable: false
  },
  {
    pattern: /Account key mismatch/i,
    message: 'Check that you selected the right wallet for this account.',
    retryable: false
  },
  {
    pattern: WALLET_LOCKED_ERROR_PATTERN,
    message: 'Wallet is locked. Please unlock and try again.',
    retryable: false
  },
  {
    pattern:
      /Zcash wallet runtime not initialized|Wallet not initialized|Account not initialized|Account not ready|Account initialization timeout/i,
    message: 'Your wallet is still loading. Try again in a moment.',
    retryable: true
  },
  {
    pattern: /Password not set/i,
    message: 'No password set. Please set up your wallet first.',
    retryable: false
  },
  {
    pattern: /Wallet not found|No wallet data found/i,
    message: 'Wallet not found. Please create or import a wallet.',
    retryable: false
  },
  {
    pattern: /Account not found|No account selected|No account available|No active account/i,
    message: 'No account available. Please select or create an account.',
    retryable: false
  },
  {
    pattern: /Could not load seed phrase|Failed to load wallet credential/i,
    message: 'Failed to load wallet data. Please try unlocking again.',
    retryable: false
  },
  {
    pattern: /Cannot remove the last account/i,
    message: 'Cannot remove the last account. Each wallet needs at least one account.',
    retryable: false
  },
  {
    pattern: /Too many failed attempts/i,
    message: 'Too many failed attempts. Account temporarily locked.',
    retryable: false
  },

  // --- Transaction ---
  {
    pattern:
      /The EVM balance (?:is insufficient|does not cover the transfer and network fee)|(?:EVM account|Private Execution Address) needs \d+ more wei for transaction value and maximum Gas/i,
    message: 'Not enough balance to cover the amount and network fee.',
    balanceAsset: 'fee',
    retryable: false
  },
  {
    pattern:
      /InsufficientFunds|insufficient.*(?:balance|fund)|not enough.*fund|balance is insufficient/i,
    message: 'Insufficient balance for this transaction.',
    balanceAsset: 'source',
    retryable: false
  },
  {
    pattern: /dust.*threshold/i,
    message: 'Amount is too small to send.',
    retryable: false
  },
  {
    pattern: /invalid.*address/i,
    message: 'Invalid recipient address. Please check and try again.',
    retryable: false
  },
  {
    pattern: /No transparent funds available to shield/i,
    message: 'No transparent funds available to shield.',
    retryable: false
  },
  {
    pattern: /Transaction timed out/i,
    message: 'Check Activity before sending again.',
    retryable: false
  },
  {
    pattern: /Failed to create transaction/i,
    message: 'Check the transaction details and try again.',
    retryable: true
  },

  // --- dApp / SDK ---
  {
    pattern: /Invalid params/i,
    message: 'Start a new request from the site.',
    retryable: false
  },
  {
    pattern: /Not authorized.*requestAccounts|No connection found/i,
    message: 'Reconnect to the site to continue.',
    retryable: false
  },
  {
    pattern: /zcash_switchNetwork is deprecated/i,
    message: 'Switch networks in your wallet settings.',
    retryable: false
  },
  {
    pattern: /Unknown method/i,
    message: 'Unsupported operation requested.',
    retryable: false
  },

  // --- Hardware Wallet ---
  {
    pattern: /Watch-only wallet.*hardware signing/i,
    message: 'This operation requires hardware wallet signing.',
    retryable: false
  },
  {
    pattern: /signing is not supported by hardware/i,
    message: 'This operation is not supported by hardware wallets.',
    retryable: false
  },
  {
    pattern: /Wallet must be unlocked to add a hardware wallet/i,
    message: 'Please unlock your wallet before adding a hardware wallet.',
    retryable: false
  },
  {
    pattern: /QR code contains no Zcash accounts/i,
    message: 'No Zcash accounts found in the QR code.',
    retryable: false
  },
  {
    pattern: /Unrecognized QR code|Unexpected QR content/i,
    message: 'Unrecognized QR code format. Please scan a valid Zcash QR code.',
    retryable: false
  },

  // --- User Action ---
  {
    pattern: /User rejected|User denied|cancelled/i,
    message: 'Request cancelled.',
    retryable: false
  },

  // --- ZNS ---
  {
    pattern: /Name not found/i,
    message: 'ZNS name not found.',
    retryable: false
  },
  {
    pattern: /Resolution failed/i,
    message: 'Check the name or enter the address instead.',
    retryable: true
  },
  {
    pattern: RPC_ENDPOINT_ERROR_PATTERN,
    message: 'Try again in a moment.',
    retryable: true
  },
  {
    pattern: /timeout|timed out/i,
    message: 'This is taking longer than usual. Try again in a moment.',
    retryable: true
  }
]

export interface ClassifiedError {
  requestFailure?: true
  balanceAsset?: ErrorMapping['balanceAsset']
  userMessage: string
  technicalMessage: string
  retryable: boolean
}

function rawErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : String(error)
}

export function isUnmappedError(error: unknown): boolean {
  if (isWalletSnapshotRecoveryError(error)) return false
  const raw = rawErrorMessage(error)
  if (readNearBalanceShortage(raw)) return false
  return (
    !classifyRequestFailure(error) && !ERROR_MAPPINGS.some(mapping => mapping.pattern.test(raw))
  )
}

export function classifyError(
  error: unknown,
  balanceSymbols?: ErrorBalanceSymbols
): ClassifiedError {
  const raw = rawErrorMessage(error)

  if (error instanceof InsufficientBalanceError) {
    return { userMessage: raw, technicalMessage: raw, retryable: false, balanceAsset: 'source' }
  }

  if (isWalletSnapshotRecoveryError(error)) {
    return {
      userMessage: WALLET_SNAPSHOT_RECOVERY_MESSAGE,
      technicalMessage: raw,
      retryable: false
    }
  }

  // Keep the available and required amounts. The generic balance rule would drop them.
  if (readNearBalanceShortage(raw)) {
    return {
      userMessage: raw,
      technicalMessage: raw,
      retryable: false,
      balanceAsset: 'source'
    }
  }

  const failure = classifyRequestFailure(error)
  if (failure) return { ...failure, requestFailure: true, technicalMessage: raw }

  for (const mapping of ERROR_MAPPINGS) {
    if (mapping.pattern.test(raw)) {
      const symbol = mapping.balanceAsset && balanceSymbols?.[mapping.balanceAsset]
      return {
        userMessage: symbol ? formatInsufficientBalance(symbol) : mapping.message,
        technicalMessage: raw,
        ...(mapping.balanceAsset ? { balanceAsset: mapping.balanceAsset } : {}),
        retryable: mapping.retryable
      }
    }
  }

  return {
    userMessage: 'This request could not be completed.',
    technicalMessage: sanitizeDiagnosticMessage(raw),
    retryable: true
  }
}

/**
 * Retry an async operation with exponential backoff.
 * Only retries when the error is classified as retryable.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; label?: string } = {}
): Promise<T> {
  const { maxAttempts = 3, baseDelayMs = 1000, label = 'operation' } = options

  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      const classified = classifyError(err)
      if (!classified.retryable || attempt === maxAttempts) {
        throw new Error(classified.userMessage)
      }
      const delay = baseDelayMs * Math.pow(2, attempt - 1)
      console.warn(
        `[Retry] ${label} attempt ${attempt}/${maxAttempts} failed: ${classified.technicalMessage}. Retrying in ${delay}ms...`
      )
      await new Promise(r => setTimeout(r, delay))
    }
  }

  throw lastError
}
