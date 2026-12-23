import assert from 'node:assert/strict'
import { test } from 'node:test'
import { docsUrlFor, isHandheld } from '../src/home/walletStore.ts'

test('the live site links to the live docs', () => {
  assert.equal(docsUrlFor('www.zknoir.com'), 'https://docs.zknoir.com/')
  assert.equal(docsUrlFor('zknoir.com'), 'https://docs.zknoir.com/')
})

test('previews and local builds link to the docs preview home page', () => {
  for (const host of [
    'feat-web-redesign.noir-wallet.pages.dev',
    'ea2928d.noir-wallet.pages.dev',
    'localhost'
  ]) {
    assert.equal(docsUrlFor(host), 'https://feat-web-redesign.noir-wallet-docs.pages.dev/')
  }
})

// A wrong answer here keeps people on a computer from the install page
test('only phones and tablets are told that the wallet needs a computer', () => {
  const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
  const safari = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15'
  for (const [userAgent, maxTouchPoints, expected] of [
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome}`, 0, false],
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome}`, 0, false],
    // Computers with a touch screen
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome}`, 10, false],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome}`, 5, false],
    [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${chrome}`, 10, false],
    [`Mozilla/5.0 (X11; Linux x86_64) ${chrome}`, 0, false],
    [`Mozilla/5.0 (Linux; Android 10; K) ${chrome.replace(' Safari', ' Mobile Safari')}`, 5, true],
    // An Android tablet leaves out "Mobile"
    [`Mozilla/5.0 (Linux; Android 10; K) ${chrome}`, 5, true],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) ${safari}`, 5, true],
    // An iPad calls itself a Mac
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`, 5, true],
    // The build renders the pages in Node, whose navigator has no maxTouchPoints
    ['Node.js/24', undefined, false]
  ]) {
    assert.equal(isHandheld({ userAgent, maxTouchPoints }), expected, userAgent)
  }
})
