import { test } from 'node:test'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const sourceRoot = fileURLToPath(new URL('../../../../src', import.meta.url))

test.describe('Background Zcash wallet runtime boundary', () => {
  test('keeps the owning runtime in Background and exposes only trusted Popup messages', () => {
    const backgroundRuntime = readFileSync(
      join(sourceRoot, 'background/chains/zcash/zcash-wallet-runtime.ts'),
      'utf8'
    )
    const background = readFileSync(
      join(sourceRoot, 'background/messaging/handlers/zcash.ts'),
      'utf8'
    )
    expect(backgroundRuntime).not.toContain("type: 'ADD_ACCOUNT'")
    expect(backgroundRuntime).not.toContain("type: 'SWITCH_ACCOUNT'")
    expect(backgroundRuntime).not.toContain("type: 'CHANGE_WALLET_PASSWORD'")
    expect(background).toContain('ESTIMATE_ZCASH_MAX_TRANSFER:')
    expect(background).toContain('ROTATE_ZCASH_SHIELDED_ADDRESS:')
  })
})
