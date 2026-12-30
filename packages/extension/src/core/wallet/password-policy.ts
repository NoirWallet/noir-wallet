import { PASSWORD_POLICY } from '@/config/wallet'

export function getPasswordCharacterCount(password: string): number {
  return Array.from(password).length
}

export function getNewPasswordIssue(password: string) {
  const length = getPasswordCharacterCount(password)
  if (length < PASSWORD_POLICY.MIN_LENGTH) return 'tooShort'
  if (length > PASSWORD_POLICY.MAX_LENGTH) return 'tooLong'
  if (/^\s+$/u.test(password)) return 'whitespaceOnly'
  return null
}

export function getNewPasswordValidationError(password: string): string | null {
  switch (getNewPasswordIssue(password)) {
    case 'tooShort':
      return `Password must be at least ${PASSWORD_POLICY.MIN_LENGTH} characters`
    case 'tooLong':
      return `Password must be no more than ${PASSWORD_POLICY.MAX_LENGTH} characters`
    case 'whitespaceOnly':
      return 'Password cannot contain only whitespace'
    case null:
      return null
  }
}

export function isNewPasswordValid(password: string): boolean {
  return getNewPasswordIssue(password) === null
}

export type PasswordStrength = 'Too Weak' | 'Weak' | 'Medium' | 'Strong'

const PASSPHRASE_MIN_LENGTH = 20
const PASSPHRASE_MIN_DISTINCT_CHARACTERS = 8
const WEAK_SCORE = 2

// The most frequent words and keyboard runs in public lists of leaked passwords.
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'password',
  'passwort',
  'welcome',
  'letmein',
  'iloveyou',
  'princess',
  'sunshine',
  'football',
  'baseball',
  'superman',
  'dragon',
  'monkey',
  'admin',
  'bitcoin',
  'qwerty',
  'qwertyuiop',
  'asdfghjkl',
  'qwertyuiopasdfghjkl',
  'qwertyuiopasdfghjklzxcvbnm',
  '1234567890qwertyuiop',
  'q1w2e3r4t5y6u7i8o9p0',
  '1q2w3e4r5t6y7u8i9o0p',
  '1qaz2wsx3edc4rfv5tgb',
  'abcdefghijklmnopqrstuvwxyz',
  '1qaz2wsx',
  '!qaz2wsx',
  '1qaz!qaz',
  '1qaz@wsx',
  'zaq!2wsx'
])

const LETTER_SUBSTITUTIONS: Readonly<Record<string, string>> = {
  '@': 'a',
  '4': 'a',
  '3': 'e',
  '1': 'i',
  '!': 'i',
  '0': 'o',
  $: 's',
  '5': 's',
  '7': 't'
}

/** Undo the usual decoration, so "P@ssw0rd" and "Password123!" both read as "Password". */
function undecorate(password: string): string {
  return password
    .replace(/[^\p{L}]{1,10}$/u, '')
    .replace(/[@431!0$57]/g, character => LETTER_SUBSTITUTIONS[character])
}

function isLongPassphrase(password: string): boolean {
  return (
    getPasswordCharacterCount(password) >= PASSPHRASE_MIN_LENGTH &&
    new Set(password.toLowerCase()).size >= PASSPHRASE_MIN_DISTINCT_CHARACTERS &&
    /\p{L}/u.test(password)
  )
}

export function getPasswordStrength(password: string): Readonly<{
  strength: PasswordStrength
  score: number
}> {
  const word = undecorate(password)
  if (COMMON_PASSWORDS.has(password.toLowerCase()) || COMMON_PASSWORDS.has(word.toLowerCase())) {
    return Object.freeze({ strength: 'Too Weak', score: 1 })
  }
  if (isLongPassphrase(password)) return Object.freeze({ strength: 'Strong', score: 4 })

  let score = 0
  const passwordLength = getPasswordCharacterCount(password)
  const minLength = PASSWORD_POLICY.MIN_LENGTH
  if (passwordLength >= minLength) score++
  if (passwordLength >= minLength + 4) score++
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++
  if (/\d/.test(password)) score++
  if (/[!@#$%^&*(),.?":{}|<>]/.test(password)) score++
  // A single capitalized word stays easy to guess whatever digits and symbols are added.
  if (/^\p{L}\p{Ll}{0,14}$/u.test(word)) score = Math.min(score, WEAK_SCORE)

  const strength: PasswordStrength =
    score <= 1 ? 'Too Weak' : score === 2 ? 'Weak' : score === 3 ? 'Medium' : 'Strong'
  return Object.freeze({ strength, score })
}

export function assertNewPassword(password: string): void {
  const error = getNewPasswordValidationError(password)
  if (error) throw new Error(error)
}
