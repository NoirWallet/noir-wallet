import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { openPage } from '../src/navigate.ts'

const sheet = name => readFileSync(new URL(`../src/home/${name}.css`, import.meta.url), 'utf8')
const values = (css, property) =>
  [...css.matchAll(new RegExp(`[\\s{;]${property}\\s*:\\s*([^;]+);`, 'g'))].map(match => match[1])

// /PQAI and /BN254Monitor once had different typefaces and sizes, and looked like two sites
test('the two trackers take their type from the site', () => {
  const ownSizes = {
    'monitor-tabs': [],
    // The letter in a chain's disc, and the line above the title on tablets and phones
    'pq-readiness': ['calc(var(--d) * 0.58)', '12px', 'inherit'],
    // The two totals, on wide screens and on phones
    'privacy-dashboard': ['44px', '34px']
  }
  for (const [name, own] of Object.entries(ownSizes)) {
    const css = sheet(name)
    // The font shorthand would also drop the optical size that site.css sets for DM Sans
    for (const property of ['font-family', 'font']) {
      for (const value of values(css, property)) assert.equal(value, 'inherit', name)
    }
    const sizes = values(css, 'font-size')
    assert.deepEqual(
      sizes.filter(size => !/^var\(--fs-[a-z]+\)$/.test(size)),
      own,
      name
    )
    const weights = values(css, 'font-weight').filter(weight => weight !== '700')
    for (const weight of weights) assert.ok(['400', '500', '600'].includes(weight), weight)
  }
})

test('their titles and section headings are as large as the home page’s', () => {
  const css = sheet('site')
  const shared = name => css.match(new RegExp(`--fs-${name}: ([^;]+);`))[1]
  const home = selector => values(css.slice(css.indexOf(`\n${selector} {`)), 'font-size')[0]
  assert.equal(shared('title'), home('.hero h1'))
  assert.equal(shared('section'), home('.h2'))
})

test('a tab opens the other page in place, and a new browser tab when asked to', t => {
  const [tracker, monitor] = ['https://www.zknoir.com/PQAI', 'https://www.zknoir.com/BN254Monitor']
  const opened = []
  const told = []
  const before = [globalThis.window, globalThis.PopStateEvent]
  t.after(() => ([globalThis.window, globalThis.PopStateEvent] = before))
  globalThis.PopStateEvent = Event
  globalThis.window = {
    location: { href: tracker },
    history: { pushState: (state, title, href) => opened.push(href) },
    dispatchEvent: event => told.push(event.type)
  }
  const click = (href, how) => {
    let stopped = false
    openPage({
      button: 0,
      currentTarget: { href },
      preventDefault: () => (stopped = true),
      ...how
    })
    return stopped
  }
  for (const how of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
    assert.equal(click(monitor, how), false)
  }
  assert.deepEqual(opened, [])
  assert.equal(click(monitor), true)
  assert.deepEqual([opened, told], [[monitor], ['popstate']])
  // The page showing already
  assert.equal(click(tracker), true)
  assert.equal(opened.length, 1)
})
