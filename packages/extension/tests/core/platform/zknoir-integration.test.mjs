import { test as it } from 'node:test'
import assert from 'node:assert/strict'
import { shouldAutoConnectDApp } from '../../../src/core/dapp/first-party-policy.ts'

const describe = it.describe

describe('zkNoir application integration', () => {
  it('auto-connects only the exact first-party application origins', () => {
    for (const host of ['app.zknoir.com', 'noirdevelop.refburrow.top']) {
      assert.equal(shouldAutoConnectDApp(`https://${host}`), true)
      for (const origin of [
        `http://${host}`,
        `https://evil.${host}`,
        `https://${host}.evil.example`,
        `https://${host}:8443`,
        `https://${host}/lending`
      ]) {
        assert.equal(shouldAutoConnectDApp(origin), false)
      }
    }
  })
})
