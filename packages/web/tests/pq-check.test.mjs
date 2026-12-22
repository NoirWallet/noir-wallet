import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compare, dueDates, sortChains, statements } from '../scripts/pq-check.mjs'

test('a date comes due on its day, from panels, milestones and other chains', () => {
  const data = {
    chains: [
      {
        id: 'near',
        hint: { text: 'target Feb', until: '2027-02-28' },
        ahead: [{ title: 'Checkpoints', until: '2027-01-31' }, { title: 'No date' }]
      }
    ],
    upcoming: [{ chain: 'bnb-chain', text: 'Testnet', until: '2026-12-21' }],
    others: [
      { id: 'sei', text: 'A vote', recheck: '2026-12-21' },
      { id: 'chia', text: 'No date' }
    ]
  }
  const ids = day => dueDates(day, data).map(item => item.id)
  assert.deepEqual(ids('2026-12-20'), [])
  assert.deepEqual(ids('2026-12-21'), ['bnb-chain', 'sei'])
  assert.deepEqual(ids('2027-02-28'), ['near', 'near', 'bnb-chain', 'sei'])
})

const PAGE =
  '<p>Quantum-safe accounts are planned for <b>2027</b>.</p><p>Fees went down this week.</p>'

test('a page is compared by what it says about quantum safety', () => {
  const before = statements(PAGE)
  assert.deepEqual([...before.values()], ['Quantum-safe accounts are planned for 2027.'])
  const saved = [...before.keys()].join(' ')
  // New markup or other news is no change
  const same = '<div>Quantum-safe  accounts are planned for 2027.</div><p>Fees went up again.</p>'
  assert.deepEqual(compare(saved, statements(same)), { added: [], gone: 0 })
  const news = '<p>Quantum-safe accounts are live on mainnet today.</p>'
  assert.deepEqual(compare(saved, statements(news)), {
    added: ['Quantum-safe accounts are live on mainnet today.'],
    gone: 1
  })
  assert.equal(compare(undefined, before), null)
  // The first word on it from a project without a plan
  assert.equal(compare('', statements(news)).added.length, 1)
  // Code a page carries is not a statement
  assert.equal(
    statements('<script>{"quantum":[{"className":"a post-quantum block of text"}]}</script>').size,
    0
  )
})

test('only a chain whose pages were read and did not change counts as unchanged', () => {
  const found = statements(PAGE)
  const saved = { page: [...found.keys()].join(' '), old: 'gone' }
  const results = new Map([
    ['page', { found }],
    ['old', { found }],
    ['new', { found }],
    ['down', { problem: 'answered 403' }],
    ['post', { problem: 'X post' }]
  ])
  const chain = (id, ...urls) => ({ id, name: id, sources: urls.map(url => ({ url })) })
  const groups = sortChains(
    [
      chain('same', 'page', 'post'),
      chain('news', 'page', 'old'),
      chain('blocked', 'page', 'down'),
      chain('posts', 'post'),
      chain('added', 'new')
    ],
    saved,
    results
  )
  const ids = group => group.map(item => item.id)
  assert.deepEqual(ids(groups.unchanged), ['same'])
  assert.deepEqual(ids(groups.changed), ['news'])
  assert.deepEqual(ids(groups.byHand), ['blocked', 'posts', 'added'])
})
