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
import { formatInsufficientBalance, formatSymbol } from './format'
import { english, type MessageKey, type Translator } from '@/i18n/translator'

export const NO_SWAP_ROUTE_NOTICE = english('swap.noRoute')

export const WALLET_SNAPSHOT_RECOVERY_MESSAGE = english('errors.resync')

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
  key: MessageKey
  retryable: boolean
  balanceAsset?: 'source' | 'fee'
}

export interface ErrorBalanceSymbols {
  readonly source?: string
  readonly fee?: string
}

export class InsufficientBalanceError extends Error {
  constructor(readonly symbol?: string) {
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
    key: 'signing.ledgerConfirmationTimedOut',
    retryable: false
  },
  {
    pattern:
      /^(?:Signing request expired|NEAR signing request expired|The NEAR signing request expired|The Solana signing request expired|RHEA Swap review is unavailable or expired|RHEA Swap review is expired|The review expired\. Review this action again\.)$/,
    key: 'signing.reviewExpired',
    retryable: false
  },
  {
    pattern: /Unable to confirm NU8 activation/i,
    key: 'errors.activation',
    retryable: true
  },
  {
    pattern: /IncompatibleTxVersion\(/i,
    key: 'errors.version',
    retryable: false
  },
  {
    pattern: /^Swap review is unavailable\. Review the Swap again\.$/i,
    key: 'errors.newQuote',
    retryable: true
  },
  {
    pattern: /EVM transaction failed simulation/i,
    key: 'errors.simulation',
    retryable: false
  },

  // --- Swap routing ---
  {
    pattern: /RHEA Swap quote expired/i,
    key: 'errors.quoteExpired',
    retryable: false
  },
  {
    pattern: /minimum (?:swap )?amount|amount.*(?:below|less than).*minimum/i,
    key: 'errors.minimum',
    retryable: false
  },
  {
    pattern:
      /no liquidity|no (?:swap )?route|route not found|failed to find.*route|token .*not found on chain|token .*not supported by 1click|unsupported (?:destination )?token|quoting for this pair is not available/i,
    key: 'swap.noRoute',
    retryable: false
  },
  {
    pattern: /1click upstream|swap provider.*unavailable|quote endpoint.*unavailable/i,
    key: 'errors.provider',
    retryable: true
  },

  // --- WASM / Worker ---
  {
    pattern: /Worker crashed|Worker not initialized|Offscreen RPC failed after|WASM.*panic/i,
    key: 'errors.restart',
    retryable: false
  },
  {
    pattern: /Web Worker is not supported/i,
    key: 'errors.browser',
    retryable: false
  },
  {
    pattern:
      /^Wallet sync (?:did not stop before (?:account )?removal|is still running\. Please try again\.)$/i,
    key: 'errors.syncRunning',
    retryable: true
  },
  {
    pattern: /SYNC_BUSY|wallet sync in progress|wallet reload in progress/i,
    key: 'errors.syncing',
    retryable: true
  },
  {
    pattern: /STALE_WALLET_RPC|^Wallet changed or (?:was removed|locked)\. Please try again\./i,
    key: 'errors.walletChanged',
    retryable: true
  },

  // --- Authentication / Account ---
  {
    pattern: /^Backup words do not match this wallet\./i,
    key: 'errors.backupMismatch',
    retryable: false
  },
  {
    pattern: /^Unable to verify this wallet backup\./i,
    key: 'errors.backupLocked',
    retryable: false
  },
  {
    pattern: /Incorrect password|Current password is incorrect|Invalid password/i,
    key: 'errors.incorrectPassword',
    retryable: false
  },
  {
    pattern: /Invalid (?:seed|recovery) phrase/i,
    key: 'errors.phrase',
    retryable: false
  },
  {
    pattern: /Account key mismatch/i,
    key: 'errors.keyMismatch',
    retryable: false
  },
  {
    pattern: WALLET_LOCKED_ERROR_PATTERN,
    key: 'errors.locked',
    retryable: false
  },
  {
    pattern:
      /Zcash wallet runtime not initialized|Wallet not initialized|Account not initialized|Account not ready|Account initialization timeout/i,
    key: 'errors.loading',
    retryable: true
  },
  {
    pattern: /Password not set/i,
    key: 'errors.passwordMissing',
    retryable: false
  },
  {
    pattern: /Wallet not found|No wallet data found/i,
    key: 'errors.walletMissing',
    retryable: false
  },
  {
    pattern: /Account not found|No account selected|No account available|No active account/i,
    key: 'errors.accountMissing',
    retryable: false
  },
  {
    pattern: /Could not load seed phrase|Failed to load wallet credential/i,
    key: 'errors.credential',
    retryable: false
  },
  {
    pattern: /Cannot remove the last account/i,
    key: 'errors.lastAccount',
    retryable: false
  },
  {
    pattern: /Too many failed attempts/i,
    key: 'errors.lockedAttempts',
    retryable: false
  },

  // --- Transaction ---
  {
    pattern:
      /The EVM balance (?:is insufficient|does not cover the transfer and network fee)|(?:EVM account|Private Execution Address) needs \d+ more wei for transaction value and maximum Gas/i,
    key: 'errors.feeBalance',
    balanceAsset: 'fee',
    retryable: false
  },
  {
    pattern:
      /InsufficientFunds|insufficient.*(?:balance|fund)|not enough.*fund|balance is insufficient/i,
    key: 'errors.balance',
    balanceAsset: 'source',
    retryable: false
  },
  {
    pattern: /dust.*threshold/i,
    key: 'errors.dust',
    retryable: false
  },
  {
    pattern: /invalid.*address/i,
    key: 'errors.recipient',
    retryable: false
  },
  {
    pattern: /No transparent funds available to shield/i,
    key: 'errors.shield',
    retryable: false
  },
  {
    pattern: /Transaction timed out/i,
    key: 'errors.checkActivity',
    retryable: false
  },
  {
    pattern: /Failed to create transaction/i,
    key: 'errors.createTransaction',
    retryable: true
  },

  // --- dApp / SDK ---
  {
    pattern: /Invalid params/i,
    key: 'errors.restartRequest',
    retryable: false
  },
  {
    pattern: /Not authorized.*requestAccounts|No connection found/i,
    key: 'errors.reconnect',
    retryable: false
  },
  {
    pattern: /zcash_switchNetwork is deprecated/i,
    key: 'errors.switchNetwork',
    retryable: false
  },
  {
    pattern: /Unknown method/i,
    key: 'errors.unsupported',
    retryable: false
  },

  // --- Hardware Wallet ---
  {
    pattern: /Watch-only wallet.*hardware signing/i,
    key: 'errors.hardwareRequired',
    retryable: false
  },
  {
    pattern: /signing is not supported by hardware/i,
    key: 'errors.hardwareUnsupported',
    retryable: false
  },
  {
    pattern: /Wallet must be unlocked to add a hardware wallet/i,
    key: 'errors.hardwareLocked',
    retryable: false
  },
  {
    pattern: /QR code contains no Zcash accounts/i,
    key: 'errors.qrEmpty',
    retryable: false
  },
  {
    pattern: /Unrecognized QR code|Unexpected QR content/i,
    key: 'errors.qrInvalid',
    retryable: false
  },

  // --- User Action ---
  {
    pattern: /User rejected|User denied|cancelled/i,
    key: 'errors.cancelled',
    retryable: false
  },

  // --- ZNS ---
  {
    pattern: /Name not found/i,
    key: 'errors.znsMissing',
    retryable: false
  },
  {
    pattern: /Resolution failed/i,
    key: 'errors.znsResolution',
    retryable: true
  },
  {
    pattern: RPC_ENDPOINT_ERROR_PATTERN,
    key: 'errors.network',
    retryable: true
  },
  {
    pattern: /timeout|timed out/i,
    key: 'errors.timeout',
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

function matchError(raw: string) {
  return ERROR_MAPPINGS.find(mapping => mapping.pattern.test(raw))
}

export function isNoSwapRouteError(error: unknown): boolean {
  return (
    !classifyRequestFailure(error) && matchError(rawErrorMessage(error))?.key === 'swap.noRoute'
  )
}

export function isUnmappedError(error: unknown): boolean {
  if (isWalletSnapshotRecoveryError(error)) return false
  const raw = rawErrorMessage(error)
  if (readNearBalanceShortage(raw)) return false
  return !classifyRequestFailure(error) && !matchError(raw)
}

export function presentError(error: unknown, t: Translator, fallback?: string): string {
  return classifyError(error, undefined, t, fallback).userMessage
}

export function classifyError(
  error: unknown,
  balanceSymbols?: ErrorBalanceSymbols,
  t: Translator = english,
  fallback?: string
): ClassifiedError {
  const raw = rawErrorMessage(error)

  if (error instanceof InsufficientBalanceError) {
    const symbol = formatSymbol(error.symbol)
    return {
      userMessage: symbol ? t('errors.asset', { symbol }) : t('errors.balance'),
      technicalMessage: raw,
      retryable: false,
      balanceAsset: 'source'
    }
  }

  if (isWalletSnapshotRecoveryError(error)) {
    return {
      userMessage: t('errors.resync'),
      technicalMessage: raw,
      retryable: false
    }
  }

  // Keep the available and required amounts. The generic balance rule would drop them.
  const shortage = readNearBalanceShortage(raw)
  if (shortage) {
    return {
      userMessage: t('swap.notEnoughNear', shortage),
      technicalMessage: raw,
      retryable: false,
      balanceAsset: 'source'
    }
  }

  const failure = classifyRequestFailure(error, t)
  if (failure) return { ...failure, requestFailure: true, technicalMessage: raw }

  const mapping = matchError(raw)
  if (mapping) {
    const symbol = mapping.balanceAsset && formatSymbol(balanceSymbols?.[mapping.balanceAsset])
    return {
      userMessage: symbol
        ? t(mapping.balanceAsset === 'fee' ? 'errors.feeAsset' : 'errors.asset', { symbol })
        : t(mapping.key),
      technicalMessage: raw,
      ...(mapping.balanceAsset ? { balanceAsset: mapping.balanceAsset } : {}),
      retryable: mapping.retryable
    }
  }

  return {
    userMessage: fallback ?? t('errors.unknown'),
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
        `[Retry] ${label} attempt ${attempt}/${maxAttempts} failed. Retrying in ${delay}ms...`
      )
      await new Promise(r => setTimeout(r, delay))
    }
  }

  throw lastError
}
