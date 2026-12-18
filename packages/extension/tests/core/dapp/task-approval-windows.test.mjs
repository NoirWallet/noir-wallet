import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { TaskAuthorizationApproval } from '../../../src/popup/components/dapp/TaskAuthorizationApproval.tsx'
import { TaskFundingApproval } from '../../../src/popup/components/dapp/TaskFundingApproval.tsx'

globalThis.chrome = { runtime: { getURL: path => `chrome-extension://noir${path}` } }

// Noon here, so six hours later is the same day.
const NOON = new Date(2026, 11, 11, 12).getTime()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ADDRESS = '0x1111111111111111111111111111111111111111'
const OTHER_ADDRESS = '0x3333333333333333333333333333333333333333'
const TOKEN = '0x2222222222222222222222222222222222222222'

// The window's text as the user reads it, one line per element.
function windowLines(Window, data) {
  const html = renderToStaticMarkup(
    createElement(Window, {
      data,
      domain: 'noir.example',
      pageUrl: 'https://noir.example/',
      isLoading: false,
      onDecision: () => {}
    })
  )
  return html.split(/<[^>]+>/).filter(line => line !== '')
}

// What the window shows next to each label.
function rowsOf(lines) {
  return Object.fromEntries(lines.map((line, index) => [line, lines[index + 1]]))
}

function timeAt(at) {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

test('the trading permission window shows its BNB limit, when it ends, and the whole token address', t => {
  t.mock.method(Date, 'now', () => NOON)

  const lines = windowLines(TaskAuthorizationApproval, {
    chain: 'bsc',
    taskSequence: 9,
    scene: 'meme',
    chainName: 'BNB Smart Chain',
    legs: [{ legIndex: 0, address: ADDRESS }],
    destinations: [],
    lamportsCap: '20000000000000000',
    tokenCaps: [{ mint: TOKEN, amountRaw: '0' }],
    maxPriorityFeeLamports: '0',
    durationMs: 6 * HOUR
  })

  expect(rowsOf(lines)).toMatchObject({
    'Most BNB the buys may spend': '0.02 BNB',
    Ends: `${timeAt(NOON + 6 * HOUR)} (6 hours)`,
    Token: TOKEN
  })
})

const FUNDING = {
  phase: 'fund',
  taskSequence: 9,
  scene: 'meme',
  chainName: 'BNB Smart Chain',
  symbol: 'BNB',
  decimals: 18,
  totalRaw: '50000000000000000',
  spreadMs: 12 * MINUTE,
  pauseAfterMs: 5 * MINUTE,
  approveBy: NOON + 2 * MINUTE,
  legs: [
    { legIndex: 0, address: ADDRESS, amountRaw: '30000000000000000' },
    { legIndex: 1, address: OTHER_ADDRESS, amountRaw: '20000000000000000' }
  ]
}

test('the funding window shows what it approves, over how long, when it asks again, and until when', () => {
  const rows = rowsOf(windowLines(TaskFundingApproval, FUNDING))
  expect(rows).toMatchObject({
    Total: '0.05 BNB',
    'Task address 1': '0.03 BNB',
    'Task address 2': '0.02 BNB',
    Covers: 'This funding only',
    Release: 'Spread over about 12 minutes',
    'If 5 minutes late': 'Pauses and asks again',
    'Approve by': timeAt(NOON + 2 * MINUTE)
  })

  // Continuing a paused funding: what is still to leave Shield, on the same terms.
  const { approveBy: _approveBy, ...resumed } = { ...FUNDING, resume: true }
  const continued = rowsOf(
    windowLines(TaskFundingApproval, { ...resumed, spreadMs: 0, pauseAfterMs: HOUR })
  )
  expect(continued).toMatchObject({
    Covers: 'This funding only',
    Release: 'Right away',
    'If 1 hour late': 'Pauses and asks again'
  })
  expect(continued).not.toHaveProperty('Approve by')

  // A return approves no funding.
  const returned = windowLines(TaskFundingApproval, {
    ...FUNDING,
    phase: 'return',
    totalRaw: undefined,
    spreadMs: undefined,
    pauseAfterMs: undefined,
    approveBy: undefined
  })
  expect(returned).not.toContain('What you approve')
})

test('a funding window that also allows trading shows the trading limit, when it ends, and the token', t => {
  t.mock.method(Date, 'now', () => NOON)
  const authorization = { tokens: [TOKEN], weiCap: '310000000000000000', durationMs: 6 * HOUR }
  const lines = windowLines(TaskFundingApproval, {
    ...FUNDING,
    symbol: 'ZEC',
    decimals: 8,
    source: 'zec',
    pay: 'zec',
    totalRaw: '31000000',
    legs: [{ legIndex: 0, address: ADDRESS, amountRaw: '31000000' }],
    authorization
  })
  expect(rowsOf(lines)).toMatchObject({
    Total: '0.31 ZEC',
    Covers: 'This funding, then trading below',
    'Most ZEC the buys may spend': '0.31 ZEC',
    Ends: `${timeAt(NOON + 6 * HOUR)} (6 hours)`,
    Token: TOKEN
  })
  expect(lines).toContain('Fund and allow trading')

  // Trading rides only on a first funding, and a malformed grant blocks the window.
  for (const data of [
    { ...FUNDING, resume: true, authorization },
    { ...FUNDING, authorization: { ...authorization, tokens: [] } },
    { ...FUNDING, authorization: { ...authorization, weiCap: '-1' } }
  ]) {
    expect(windowLines(TaskFundingApproval, data)).toContain(
      'The task funding request is invalid or expired.'
    )
  }
})

const FROM_ZCASH = {
  phase: 'fund',
  taskSequence: 9,
  scene: 'meme',
  chainName: 'BNB Smart Chain',
  symbol: 'ZEC',
  decimals: 8,
  pay: 'zec',
  totalRaw: '3000000',
  approveBy: NOON + 2 * MINUTE,
  zcash: {
    feeRaw: '15000',
    expectedOutputRaw: '42900000021000000',
    minimumOutputRaw: '42471000020790000',
    outputSymbol: 'BNB',
    outputDecimals: 18
  },
  legs: [{ legIndex: 0, address: ADDRESS, amountRaw: '3000000' }]
}

test('funding from Zcash shows the ZEC that leaves the account, its fee and the BNB it becomes', () => {
  const lines = windowLines(TaskFundingApproval, FROM_ZCASH)
  expect(rowsOf(lines)).toMatchObject({
    Amount: '0.03 ZEC',
    'Zcash network fee': '0.00015 ZEC',
    Release: 'Once you approve'
  })
  expect(lines).toContain('Leaves your Zcash account')
  expect(lines).not.toContain('Leaves Shield')
  expect(lines).toContain('Fund from Zcash')

  const topUp = windowLines(TaskFundingApproval, {
    ...FROM_ZCASH,
    zcash: { ...FROM_ZCASH.zcash, topUp: true }
  })
  expect(topUp).toContain('Top up from Zcash')
})

test('withdrawing says the tokens stay and the addresses keep trading', () => {
  const lines = windowLines(TaskFundingApproval, {
    phase: 'withdraw',
    taskSequence: 9,
    scene: 'meme',
    chainName: 'BNB Smart Chain',
    symbol: 'ZEC',
    decimals: 8,
    pay: 'zec',
    legs: [{ legIndex: 0, address: ADDRESS }]
  })
  expect(lines).toContain('Withdraw to Shield')
  expect(lines).toContain('What happens')
  expect(lines).not.toContain('What you approve')
})

test('a trading permission of days reads in days', t => {
  t.mock.method(Date, 'now', () => NOON)
  const lines = windowLines(TaskAuthorizationApproval, {
    chain: 'bsc',
    taskSequence: 9,
    scene: 'meme',
    chainName: 'BNB Smart Chain',
    legs: [{ legIndex: 0, address: ADDRESS }],
    destinations: [],
    lamportsCap: '20000000000000000',
    tokenCaps: [{ mint: TOKEN, amountRaw: '0' }],
    maxPriorityFeeLamports: '0',
    durationMs: 7 * 24 * HOUR
  })
  expect(rowsOf(lines).Ends).toMatch(/\(7 days\)$/)
})
