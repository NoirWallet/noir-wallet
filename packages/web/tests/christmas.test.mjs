import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isValidPostLink } from '../src/activities/christmas/post-link.ts'
import { buildXIntentUrl } from '../src/activities/shared/x-intent.ts'

test('buildXIntentUrl puts the post text on the X tweet intent', () => {
  const url = new URL(buildXIntentUrl({ text: 'Shield & Scratch' }))
  assert.equal(url.origin + url.pathname, 'https://x.com/intent/tweet')
  assert.equal(url.searchParams.get('text'), 'Shield & Scratch')
  assert.equal(url.searchParams.get('url'), null)
})

test('buildXIntentUrl includes an optional url', () => {
  const url = new URL(
    buildXIntentUrl({
      text: 'Shield & Scratch',
      url: 'https://zknoir.com/campaign/christmas'
    })
  )
  assert.equal(url.searchParams.get('text'), 'Shield & Scratch')
  assert.equal(url.searchParams.get('url'), 'https://zknoir.com/campaign/christmas')
})

test('post links accept x.com and twitter.com status URLs', () => {
  for (const value of [
    'https://x.com/noir_wallet/status/1234567890',
    'https://www.x.com/noir_wallet/status/1234567890',
    'https://twitter.com/noir_wallet/status/1234567890',
    'https://www.twitter.com/noir_wallet/status/1234567890?s=20',
    'https://x.com/noir_wallet/status/1234567890#share'
  ]) {
    assert.equal(isValidPostLink(value), true, value)
  }
})

test('post links reject other strings', () => {
  for (const value of [
    '',
    'not a link',
    'http://x.com/noir_wallet/status/1234567890',
    'https://x.com/noir_wallet',
    'https://x.com/intent/tweet?text=hi',
    'https://example.com/noir_wallet/status/1234567890',
    'https://x.com/noir_wallet/status/abc'
  ]) {
    assert.equal(isValidPostLink(value), false, value)
  }
})
