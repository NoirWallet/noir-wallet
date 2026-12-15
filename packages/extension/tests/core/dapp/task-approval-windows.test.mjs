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
