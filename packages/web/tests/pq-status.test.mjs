import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { formatDayFirst, formatSize } from '../src/home/privacy/format.ts'
import { COMING_SOON, NOIR_CHAINS, SWAP_CHAINS, isDay } from '../src/home/privacy/pq.ts'
import { ZEC_GUIDES, ZEC_STEPS, chainGuide } from '../src/home/privacy/pq-guide.ts'
import {
  NOIR_PQ,
  SWAP_PQ,
  PQ_CHAINS,
  PQ_CHECKED,
  PQ_UPCOMING,
  isAhead,
  CHECKED_WITHIN,
  checkedOn
} from '../src/home/privacy/pq-notes.ts'
import { CHECKED_ON } from '../src/home/privacy/pq-checked.ts'
import { OTHER_PQ } from '../src/home/privacy/pq-others.ts'
import {
  MARKET_GROUPS,
  PQ_MARKET,
  isNoirChain,
  listStep,
  statusLine,
  stepDate
} from '../src/home/privacy/pq-market.ts'
import { PQ_VALUES } from '../src/home/privacy/pq-values.ts'
import {
  ADDRESS_LABELS,
  PQ_STEPS,
  STATUS_LABELS,
  byValue,
  chainFromHash,
  chainHash,
  statusStep
} from '../src/home/privacy/pq-status.ts'

test('a status fills one to four steps', () => {
  assert.deepEqual(PQ_STEPS.map(statusStep), [1, 2, 3, 4])
  assert.equal(statusStep('none'), 0)
})

test('a chain’s panel has its own address', () => {
  assert.equal(chainHash('bnb-chain'), '#chain-bnb-chain')
  assert.equal(chainFromHash('#chain-bnb-chain'), 'bnb-chain')
  assert.equal(chainFromHash('#railgun'), null)
  assert.equal(chainFromHash('#chain-'), null)
  assert.equal(chainFromHash('#chain-<b>'), null)
})

test('every chain in Noir or coming to it has dated notes and https sources', () => {
  const ids = [...NOIR_CHAINS, ...SWAP_CHAINS, ...COMING_SOON]
  assert.deepEqual(PQ_CHAINS.map(chain => chain.id).sort(), ids.sort())
  assert.ok(isDay(PQ_CHECKED))
  for (const chain of PQ_CHAINS) {
    assert.ok(chain.name && [...PQ_STEPS, 'none'].includes(chain.status), chain.id)
    // Without a public plan there is nothing dated to show
    if (chain.status === 'none') assert.deepEqual([...chain.done, ...chain.ahead], [])
    for (const item of [...chain.ahead, chain.hint ?? {}]) {
      if (item.until !== undefined) assert.ok(isDay(item.until), `${chain.id}: ${item.until}`)
    }
    const days = chain.done.map(item => Date.parse(`${item.date} UTC`))
    assert.ok(
      days.every(day => day <= Date.parse(CHECKED_ON[chain.id])),
      chain.id
    )
    assert.deepEqual(
      days,
      [...days].sort((a, b) => b - a),
      `${chain.id}: newest first`
    )
    const urls = chain.sources.map(source => source.url)
    assert.ok(urls.length > 0, chain.id)
    assert.equal(new Set(urls).size, urls.length, chain.id)
    for (const url of urls) assert.equal(new URL(url).protocol, 'https:', url)
  }
  for (const item of PQ_UPCOMING) {
    assert.ok(ids.includes(item.chain), item.chain)
    assert.ok(isDay(item.until), item.until)
  }
  const untils = PQ_UPCOMING.map(item => item.until)
  assert.deepEqual(untils, [...untils].sort())
})

test('every chain in Noir has a guide, and its links reach headings in the user guide', () => {
  for (const id of COMING_SOON) assert.equal(chainGuide(id), null)
  assert.equal(chainGuide('sui'), null)
  // Zcash has its own steps and links
  assert.equal(chainGuide('zcash'), null)
  const paths = [...NOIR_CHAINS, ...SWAP_CHAINS].filter(id => id !== 'zcash').map(chainGuide)
  assert.ok(paths.every(Boolean))
  for (const path of [...new Set(paths), ...ZEC_GUIDES.map(link => link.path)]) {
    const [page, anchor] = path.split('/#')
    const text = readFileSync(
      new URL(`../../docs/content/docs/${page}.mdx`, import.meta.url),
      'utf8'
    )
    const anchors = [...text.matchAll(/^\s*#{2,4} (.+)$/gm)].map(([, heading]) =>
      heading
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, '')
        .replaceAll(' ', '-')
    )
    assert.ok(anchors.includes(anchor), path)
  }
})

test('the steps for moving ZEC use the wallet’s own words', () => {
  const root = new URL('../../extension/src/', import.meta.url)
  const messages = [
    ...readdirSync(new URL('i18n/messages/', root)).map(name => `i18n/messages/${name}`),
    // The button on the ZEC row
    'popup/components/zcash/ZcashFundingBadge.tsx'
  ]
    .map(file => readFileSync(new URL(file, root), 'utf8'))
    .join('\n')
  for (const step of ZEC_STEPS) {
    const words = step.split('*').filter((_, index) => index % 2 === 1)
    assert.ok(words.length > 0, step)
    assert.equal(step.split('*').length % 2, 1, `an asterisk without its pair: ${step}`)
    for (const word of words) assert.ok(messages.includes(`'${word}'`), word)
  }
})

test('a chain’s row gives its status and a date that is still ahead', () => {
  const now = Date.parse('2026-12-21T12:00:00Z')
  const line = (id, at = now) =>
    statusLine(
      PQ_CHAINS.find(chain => chain.id === id),
      at
    )
  assert.equal(line('ethereum'), 'Testing · Mar–Apr 2027 target')
  assert.equal(line('ethereum', Date.parse('2027-05-01T00:00:00Z')), 'Testing')
  assert.equal(line('near'), 'Live on NEAR · Not in Noir')
  assert.equal(line('hyperevm'), 'Testing · No mainnet date')
  assert.equal(line('plasma'), 'No public plan')
  // A label of its own still names the status it stands in for
  const first = text => text.split(' ')[0]
  for (const { id, status, hint } of PQ_CHAINS) {
    if (hint?.label) assert.equal(first(hint.label), first(STATUS_LABELS[status]), id)
  }
  assert.equal(stepDate('No date'), 'No date yet')
  assert.equal(stepDate('Jan 2027'), 'Jan 2027')
})

test('dates pass at the end of their day', () => {
  const item = { until: '2026-12-21' }
  assert.equal(isAhead(item, Date.parse('2026-12-21T23:59:00Z')), true)
  assert.equal(isAhead(item, Date.parse('2026-12-22T00:00:00Z')), false)
  assert.equal(isAhead({}, Date.parse('2030-01-01T00:00:00Z')), true)
  assert.equal(formatDayFirst('2026-12-07'), '7 Dec 2026')
})

test('the other chains are not in Noir, and each has a status and https sources', () => {
  const ids = OTHER_PQ.map(chain => chain.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const chain of OTHER_PQ) {
    assert.ok(!PQ_CHAINS.some(known => known.id === chain.id), chain.id)
    assert.ok([...PQ_STEPS, 'none'].includes(chain.status), chain.id)
    assert.ok(chain.name && chain.text && chain.sources.length > 0, chain.id)
    for (const { url } of chain.sources) assert.equal(new URL(url).protocol, 'https:', url)
  }
})

test('chains run from the most valuable down, after Zcash', () => {
  for (const { id } of [...PQ_CHAINS, ...OTHER_PQ]) assert.ok(PQ_VALUES[id] > 0, id)
  assert.equal(PQ_CHAINS[0].id, 'zcash')
  const values = PQ_CHAINS.slice(1).map(chain => PQ_VALUES[chain.id])
  assert.deepEqual(
    values,
    [...values].sort((a, b) => b - a)
  )
  assert.deepEqual([{ id: 'bitcoin' }, { id: 'zcash' }].sort(byValue)[0], { id: 'zcash' })
})

test('the first screen can tell built-in chains from those in Swap', () => {
  const builtIn = NOIR_PQ.filter(chain => !SWAP_PQ.includes(chain)).map(chain => chain.id)
  assert.deepEqual(builtIn.sort(), [...NOIR_CHAINS].sort())
})

test('every chain has the day it was checked, and says when that is too long ago', () => {
  const ids = [...PQ_CHAINS, ...OTHER_PQ].map(chain => chain.id)
  assert.deepEqual(Object.keys(CHECKED_ON).sort(), ids.sort())
  for (const [id, day] of Object.entries(CHECKED_ON)) assert.ok(isDay(day), id)
  const checked = Date.parse(`${CHECKED_ON.zcash}T00:00:00Z`)
  const day = 24 * 60 * 60_000
  assert.equal(checkedOn('zcash', checked + CHECKED_WITHIN * day).late, false)
  assert.equal(checkedOn('zcash', checked + (CHECKED_WITHIN + 1) * day).late, true)
  assert.equal(checkedOn('unknown', checked).late, true)
})

test('another chain’s text with a date ahead has a day to look again', () => {
  for (const { id, text, recheck } of OTHER_PQ) {
    if (recheck !== undefined) assert.ok(isDay(recheck), id)
    if (/\b20(2[7-9]|[3-9]\d)\b/.test(text)) assert.ok(recheck, id)
  }
})

test('the market holds every chain once, with Noir’s first at each step', () => {
  assert.equal(PQ_MARKET.length, PQ_CHAINS.length + OTHER_PQ.length)
  assert.deepEqual(PQ_MARKET.filter(isNoirChain), PQ_CHAINS)
  const listed = MARKET_GROUPS.flatMap(group => group.chains.map(chain => chain.id))
  assert.deepEqual(listed.sort(), PQ_MARKET.map(chain => chain.id).sort())
  for (const { status, chains } of MARKET_GROUPS) {
    assert.ok(
      chains.every(chain => chain.status === status),
      status
    )
    const noir = chains.filter(isNoirChain)
    assert.deepEqual(chains.slice(0, noir.length), noir, status)
  }
})

test('the list says what happens to each chain’s address and what comes next', () => {
  const now = Date.parse('2026-12-21T12:00:00Z')
  for (const chain of PQ_MARKET) {
    assert.ok(ADDRESS_LABELS[chain.address], chain.id)
    // Without a public plan there is nothing to say about the address or the next step
    assert.equal(chain.address === 'none', chain.status === 'none', chain.id)
    assert.equal(listStep(chain, now) === null, chain.status === 'none', chain.id)
  }
  // For Noir's chains the short answer agrees with the one in the panel
  const says = { stays: /^Yes/, planned: /^(Yes|Planned)/, changes: /^No\./, none: /^No plan/ }
  for (const { id, address, facts } of PQ_CHAINS) {
    const [, answer] = facts.find(([label]) => label === 'Keeps your address')
    if (says[address]) assert.match(answer, says[address], id)
  }
  for (const { id, step, recheck } of OTHER_PQ) {
    if (step && step.when !== 'No date') assert.ok(recheck, id)
  }
})

test('the list shows the marked step of a chain, or the first one still ahead', () => {
  const ahead = [
    { when: 'Dec 2026', title: 'Test network', text: '', until: '2026-12-31' },
    { when: 'Jan 2027', title: 'Design chosen', text: '', until: '2027-01-31' },
    { when: 'Q1 2027 target', title: 'Mainnet', text: '', main: true }
  ]
  const chain = { ...PQ_CHAINS[0], ahead }
  const unmarked = { ...chain, ahead: ahead.map(item => ({ ...item, main: undefined })) }
  assert.equal(listStep(chain, Date.parse('2026-12-21T12:00:00Z')).title, 'Mainnet')
  assert.equal(listStep(unmarked, Date.parse('2026-12-21T12:00:00Z')).title, 'Test network')
  assert.equal(listStep(unmarked, Date.parse('2027-01-01T12:00:00Z')).title, 'Design chosen')
  const ethereum = PQ_CHAINS.find(({ id }) => id === 'ethereum')
  assert.equal(ethereum.ahead.filter(item => item.main).length, 1)
  for (const { id, ahead } of PQ_CHAINS) assert.ok(ahead.filter(item => item.main).length <= 1, id)
})

test('a chain’s size is written to three figures', () => {
  assert.equal(formatSize(1_240_000_000_000), '$1.2T')
  assert.equal(formatSize(912_966_707_352), '$913B')
  assert.equal(formatSize(11_270_000_000), '$11.3B')
  assert.equal(formatSize(998_600_000), '$999M')
  assert.equal(formatSize(25_040_000), '$25.0M')
})

test('dates in the texts have one short form, such as 21 Dec 2026', () => {
  const months = 'January|February|March|April|June|July|August|September|October|November|December'
  for (const chain of [...PQ_CHAINS, ...OTHER_PQ]) {
    const long = JSON.stringify(chain).match(new RegExp(`\\b\\d{1,2} (${months})\\b`))
    assert.equal(long?.[0], undefined, chain.id)
  }
})
