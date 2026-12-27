import { test } from 'node:test'
import { expect } from '@playwright/test'
import { SecureStorage } from '../../../src/infrastructure/keyring/secure-storage.ts'

test('classifies missing, malformed, and failed authentication without hiding key derivation errors', async () => {
  const originalDeriveKey = SecureStorage.deriveKey
  const stored = await SecureStorage.encrypt(
    JSON.stringify({ seedPhrase: 'public test phrase' }),
    'correct'
  )
  try {
    await expect(SecureStorage.inspectEnvelope(stored, 'correct')).resolves.toEqual({
      status: 'valid',
      data: { seedPhrase: 'public test phrase' }
    })
    await expect(SecureStorage.inspectEnvelope(stored, 'incorrect')).resolves.toEqual({
      status: 'wrong_password'
    })
    await expect(SecureStorage.inspectEnvelope(undefined, 'correct')).resolves.toEqual({
      status: 'missing'
    })
    await expect(
      SecureStorage.inspectEnvelope({ ...stored, iv: 'bad' }, 'correct')
    ).resolves.toEqual({
      status: 'invalid'
    })
    SecureStorage.deriveKey = async () => {
      throw new Error('KDF unavailable')
    }
    await expect(SecureStorage.inspectEnvelope(stored, 'correct')).rejects.toThrow(
      'KDF unavailable'
    )
  } finally {
    SecureStorage.deriveKey = originalDeriveKey
  }
})
