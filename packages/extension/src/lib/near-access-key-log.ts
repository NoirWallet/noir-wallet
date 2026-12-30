/**
 * Failure line for NEAR access-key work.
 * Tokens must match SAFE_TOKEN. Callers pass neither secrets nor Error objects.
 */
import { logger } from './logger'

const SAFE_TOKEN = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/

export function logNearAccessKeyFailure(
  stage: string,
  code: string,
  ...details: readonly string[]
): void {
  const tokens = [
    safeToken(stage, 'unknown-stage'),
    safeToken(code, 'unknown-code'),
    ...details.filter(detail => SAFE_TOKEN.test(detail))
  ]
  logger.error(`[NEAR access key] ${tokens.join(' ')}`)
}

export function nearAccessKeyErrorName(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError'
  return SAFE_TOKEN.test(error.name) ? error.name : 'UnknownError'
}

function safeToken(value: string, fallback: string): string {
  return SAFE_TOKEN.test(value) ? value : fallback
}
