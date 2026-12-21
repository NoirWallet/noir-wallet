import { test } from 'node:test'
import { expect } from '@playwright/test'

import { parseTaskAuthorizationList } from '../../../src/core/accounts/task-authorization-list.ts'

// The list the Background sends the settings and task pages, for one BSC permission from `origin`.
function list(origin) {
  return {
    accountKey: 'account:1',
    authorizations: [
      {
        taskSequence: 3,
        scene: 'meme',
        origin,
        expiresAt: 1_800_000_000_000,
        chain: 'bsc',
        lamportsSpent: '5000000000000000',
        lamportsCap: '20000000000000000',
        tokens: [{ mint: `0x${'1'.repeat(40)}`, spentRaw: '0', capRaw: '0' }]
      }
    ]
  }
}

test('a development build lists a permission given to the local workbench', () => {
  const channel = globalThis.__BUILD_CHANNEL__
  try {
    globalThis.__BUILD_CHANNEL__ = 'development'
    expect(parseTaskAuthorizationList(list('http://localhost:5004')).authorizations).toHaveLength(1)
    globalThis.__BUILD_CHANNEL__ = 'production'
    expect(() => parseTaskAuthorizationList(list('http://localhost:5004'))).toThrow('origin')
    expect(parseTaskAuthorizationList(list('https://app.zknoir.com')).authorizations).toHaveLength(
      1
    )
  } finally {
    if (channel === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = channel
  }
})
