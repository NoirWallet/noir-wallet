import assert from 'node:assert/strict'
import test from 'node:test'

import { resolveHistoryApiOrigin } from '../../../scripts/lib/extension-build-config.ts'

test('uses the deployed EVM history proxy by default in every build channel', () => {
  for (const channel of ['development', 'beta', 'production']) {
    for (const configured of [undefined, '', '  ']) {
      assert.equal(resolveHistoryApiOrigin(configured, channel), 'https://history-proxy.zknoir.com')
    }
  }
})

test('accepts HTTPS overrides and local development history proxies', () => {
  for (const origin of ['http://localhost:8799', 'http://127.0.0.1:8799']) {
    assert.equal(resolveHistoryApiOrigin(origin + '/', 'development'), origin)
  }
  assert.equal(
    resolveHistoryApiOrigin(' https://custom-history.example/ ', 'production'),
    'https://custom-history.example'
  )
  assert.equal(
    resolveHistoryApiOrigin('https://custom-history.example/', 'beta'),
    'https://custom-history.example'
  )
})

test('rejects credentials, paths, queries and unsafe history proxy origins', () => {
  for (const configured of [
    'not-a-url',
    'http://localhost:8799',
    'http://history.example',
    'https://key@history.example',
    'https://history.example/api',
    'https://history.example?key=private',
    'https://history.example#fragment'
  ]) {
    assert.throws(() => resolveHistoryApiOrigin(configured, 'production'))
  }
  assert.throws(() => resolveHistoryApiOrigin('http://history.example', 'development'))
  for (const origin of ['http://localhost:8799', 'http://127.0.0.1:8799']) {
    assert.throws(() => resolveHistoryApiOrigin(origin, 'beta'), /credential-free HTTPS origin/)
  }
})
