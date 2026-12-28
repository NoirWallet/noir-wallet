import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseHomeAdJump,
  parseHomeAdList,
  resolveHomeAdInternalPath
} from '@/popup/services/home-ad-jump'

const internalExport = '/export-private-key?walletId=<walletId>&accountId=<accountId>&chain=near'
const internalKeys = '/near-access-keys?walletId=<walletId>&accountId=<accountId>'

function ad(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Campaign',
    text: 'Open the offer',
    image_url: 'https://cdn.example/ad.png',
    jump_url: 'https://www.zknoir.com/campaign',
    ...overrides
  }
}

test('HTTPS jump URLs without credentials are external', () => {
  assert.deepEqual(parseHomeAdJump('https://www.zknoir.com/campaign/christmas'), {
    kind: 'external',
    url: 'https://www.zknoir.com/campaign/christmas'
  })
})

test('unsafe or non-HTTPS jump URLs are rejected', () => {
  for (const jump of [
    'http://example.com',
    'javascript:alert(1)',
    'data:text/html,hi',
    'chrome-extension://abc/page',
    '//evil.example/phish',
    'export-private-key',
    'https://user:pass@example.com/ad'
  ]) {
    assert.equal(parseHomeAdJump(jump), null)
  }
})

test('allowlisted internal paths keep placeholders until click', () => {
  assert.deepEqual(parseHomeAdJump(internalExport), { kind: 'internal', path: internalExport })
  assert.deepEqual(parseHomeAdJump(internalKeys), { kind: 'internal', path: internalKeys })
})

test('internal ads outside the allowlist or without account placeholders are dropped', () => {
  for (const jump of [
    '/near-access-keys/export?walletId=<walletId>&accountId=<accountId>',
    '/view-seed-phrase?walletId=<walletId>&accountId=<accountId>',
    '/approval?walletId=<walletId>&accountId=<accountId>',
    '/export-private-key?accountId=<accountId>',
    '/export-private-key?walletId=<walletId>',
    '/export-private-key?walletId=wallet-1&accountId=account-1'
  ]) {
    assert.equal(parseHomeAdJump(jump), null)
  }
})

test('internal click substitutes encoded account ids and rechecks the allowlist', () => {
  assert.equal(
    resolveHomeAdInternalPath(internalExport, 'wallet 1', 'acct/2'),
    '/export-private-key?walletId=wallet%201&accountId=acct%2F2&chain=near'
  )
  assert.equal(resolveHomeAdInternalPath(internalExport, null, 'acct'), null)
  assert.equal(resolveHomeAdInternalPath(internalExport, 'wallet', ''), null)
  assert.equal(
    resolveHomeAdInternalPath(
      '/export-private-key?walletId=<walletId>&accountId=<accountId>&next=<other>',
      'wallet',
      'acct'
    ),
    null
  )
  assert.equal(
    resolveHomeAdInternalPath(
      '/near-access-keys/export?walletId=<walletId>&accountId=<accountId>',
      'wallet',
      'acct'
    ),
    null
  )
})

test('home ads keep every valid entry, prefer a mobile HTTPS image, and hide an empty valid list', () => {
  const now = 1_700_000_000
  const parsed = parseHomeAdList(
    [
      ad({ jump_url: 'http://example.com' }),
      ad({
        title: 'Internal',
        jump_url: internalExport,
        image_mobile_url: 'https://cdn.example/mobile.png',
        ranking: 2
      }),
      ad({ title: 'Later', ranking: 1, jump_url: 'https://www.zknoir.com/later' }),
      { title: 'Missing text', image_url: 'https://cdn.example/ad.png', jump_url: 'https://x.test' }
    ],
    now
  )
  assert.deepEqual(
    parsed.map(item => item.title),
    ['Later', 'Internal']
  )
  assert.equal(parsed[1]?.imageUrl, 'https://cdn.example/mobile.png')
  assert.deepEqual(parseHomeAdList([ad({ jump_url: '/approval' })], now), [])
})

test('numeric ranking sorts ascending and unranked ads keep original order after ranked ads', () => {
  const parsed = parseHomeAdList([
    ad({ title: 'Unranked A' }),
    ad({ title: 'Rank 2', ranking: 2 }),
    ad({ title: 'Unranked B', ranking: '1' }),
    ad({ title: 'Rank 1', ranking: 1 }),
    ad({ title: 'Rank 2 again', ranking: 2 })
  ])
  assert.deepEqual(
    parsed.map(item => item.title),
    ['Rank 1', 'Rank 2', 'Rank 2 again', 'Unranked A', 'Unranked B']
  )
})

test('ads with no numeric ranking keep the original relative order', () => {
  const parsed = parseHomeAdList([
    ad({ title: 'First' }),
    ad({ title: 'Second', ranking: 'high' }),
    ad({ title: 'Third' })
  ])
  assert.deepEqual(
    parsed.map(item => item.title),
    ['First', 'Second', 'Third']
  )
})

test('show windows treat 0 as unbounded and drop ads outside Unix-second bounds', () => {
  const now = 1_700_000_000
  const parsed = parseHomeAdList(
    [
      ad({ title: 'Open', show_start_time: 0, show_end_time: 0 }),
      ad({ title: 'Too early', show_start_time: now + 10, show_end_time: 0 }),
      ad({ title: 'Too late', show_start_time: 0, show_end_time: now - 10 }),
      ad({ title: 'Active', show_start_time: now - 10, show_end_time: now + 10 }),
      ad({ title: 'Bad bound', show_start_time: 'soon' })
    ],
    now
  )
  assert.deepEqual(
    parsed.map(item => item.title),
    ['Open', 'Active']
  )
})
