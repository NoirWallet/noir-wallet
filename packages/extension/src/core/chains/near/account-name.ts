const NAMED_ACCOUNT_SUFFIX = '.near'
const MINIMUM_PREFIX_LENGTH = 2
const MAXIMUM_PREFIX_LENGTH = 32
const NAMED_ACCOUNT_PREFIX = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/
const SUGGESTED_CONSONANTS = 'bcdfghjklmnpqrstvwxyz'
const SUGGESTED_VOWELS = 'aeiou'
const SUGGESTED_LETTER_COUNT = 7
const SUGGESTED_DIGIT_COUNT = 4

export function isNearNamedAccountId(value: string): boolean {
  if (typeof value !== 'string' || !value.endsWith(NAMED_ACCOUNT_SUFFIX)) return false
  const prefix = value.slice(0, -NAMED_ACCOUNT_SUFFIX.length)
  return (
    prefix.length >= MINIMUM_PREFIX_LENGTH &&
    prefix.length <= MAXIMUM_PREFIX_LENGTH &&
    NAMED_ACCOUNT_PREFIX.test(prefix)
  )
}

export function suggestNearAccountName(random: (size: number) => Uint8Array): string {
  const bytes = random(SUGGESTED_LETTER_COUNT + SUGGESTED_DIGIT_COUNT)
  if (bytes.length !== SUGGESTED_LETTER_COUNT + SUGGESTED_DIGIT_COUNT) {
    throw new Error('NEAR account name randomness has the wrong length')
  }
  let name = ''
  for (let index = 0; index < SUGGESTED_LETTER_COUNT; index += 1) {
    const alphabet = index % 2 === 0 ? SUGGESTED_CONSONANTS : SUGGESTED_VOWELS
    name += alphabet[bytes[index] % alphabet.length]
  }
  for (let index = 0; index < SUGGESTED_DIGIT_COUNT; index += 1) {
    name += String(bytes[SUGGESTED_LETTER_COUNT + index] % 10)
  }
  if (!isNearNamedAccountId(`${name}.near`)) {
    throw new Error('Suggested NEAR account name is invalid')
  }
  return name
}

export function parseNearNamedAccountId(value: unknown, label = 'NEAR named account'): string {
  if (typeof value !== 'string' || !isNearNamedAccountId(value)) {
    throw new Error(`${label} must be a <prefix>.near account`)
  }
  return value
}
