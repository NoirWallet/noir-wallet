const NAMED_ACCOUNT_SUFFIX = '.near'
const MINIMUM_PREFIX_LENGTH = 2
const MAXIMUM_PREFIX_LENGTH = 32
const NAMED_ACCOUNT_PREFIX = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/

export function isNearNamedAccountId(value: string): boolean {
  if (typeof value !== 'string' || !value.endsWith(NAMED_ACCOUNT_SUFFIX)) return false
  const prefix = value.slice(0, -NAMED_ACCOUNT_SUFFIX.length)
  return (
    prefix.length >= MINIMUM_PREFIX_LENGTH &&
    prefix.length <= MAXIMUM_PREFIX_LENGTH &&
    NAMED_ACCOUNT_PREFIX.test(prefix)
  )
}

export function parseNearNamedAccountId(value: unknown, label = 'NEAR named account'): string {
  if (typeof value !== 'string' || !isNearNamedAccountId(value)) {
    throw new Error(`${label} must be a <prefix>.near account`)
  }
  return value
}
