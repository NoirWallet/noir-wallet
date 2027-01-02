import { test } from 'node:test'
import { expect } from '@playwright/test'
import { classifyError } from '../../../src/lib/errors'
import { useOnboardingStore } from '../../../src/store/onboarding-store'

test('ignores an obsolete import error after the recovery phrase changes', async context => {
  const originalChrome = globalThis.chrome
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<{ success: false; error: string }>()
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({}) },
      session: { set: async () => {} },
      onChanged: { addListener() {} }
    },
    runtime: {
      sendMessage: () => {
        started.resolve()
        return response.promise
      }
    }
  } as unknown as typeof chrome
  context.after(() => {
    useOnboardingStore.getState().reset()
    globalThis.chrome = originalChrome
  })

  const { importOnboardingWallet } = await import('../../../src/services/wallet/onboarding')
  useOnboardingStore.getState().setImportedSeedPhrase('old phrase')
  const pending = importOnboardingWallet('addWallet')
  await Promise.race([started.promise, pending])
  expect(useOnboardingStore.getState().isLoading).toBe(true)
  useOnboardingStore.getState().setImportedSeedPhrase('new phrase')
  response.resolve({
    success: false,
    error: 'Invalid recovery phrase. Please check and try again.'
  })

  await expect(pending).resolves.toBeNull()
  expect(useOnboardingStore.getState()).toMatchObject({
    importedSeedPhrase: 'new phrase',
    error: null,
    isLoading: false
  })
})

test('preserves an already classified recovery phrase error', () => {
  expect(
    classifyError(new Error('Invalid recovery phrase. Please check and try again.')).userMessage
  ).toBe('Invalid recovery phrase. Please check and try again.')
})
