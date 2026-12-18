import { test } from 'node:test'
import { expect } from '@playwright/test'

import { formatLogError, formatWalletLogPrefix } from '../../../src/lib/logger.ts'

test('formats wallet logs with the final four account ID characters', () => {
  expect(formatWalletLogPrefix('Wallet 4', 'account-12345678')).toBe('[Wallet 4:5678]')
})
