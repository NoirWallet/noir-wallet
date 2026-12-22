import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentAddress } from '../src/moved.ts'
import { SEO_PAGES } from '../src/seo.ts'

const goes = address => {
  const { path, search, hash } = currentAddress(new URL(address, 'https://www.zknoir.com'))
  return `${path}${search}${hash}`
}

test('every page keeps its own address, with or without a slash at the end', () => {
  for (const { path } of SEO_PAGES) {
    assert.equal(goes(path), path)
    assert.equal(goes(`${path}?utm_source=x#part`), `${path}?utm_source=x#part`)
    if (path !== '/') assert.equal(goes(`${path}/`), path)
  }
})

test('old addresses lead to the page that took their place', () => {
  assert.equal(goes('/shield-and-win'), '/campaign')
  assert.equal(goes('/feedback-rewards/#submit'), '/feedback#submit')
  assert.equal(goes('/privacy?risk=bn254'), '/BN254Monitor?risk=bn254')
})

test('the paths with capitals open however they are typed', () => {
  assert.equal(goes('/pqai'), '/PQAI')
  assert.equal(goes('/Pqai/#chain-solana'), '/PQAI#chain-solana')
  assert.equal(goes('/bn254monitor#railgun'), '/BN254Monitor#railgun')
})

test('the quantum tracker’s first addresses, on the BN254 monitor, lead to its own page', () => {
  assert.equal(goes('/BN254Monitor?view=pq'), '/PQAI')
  assert.equal(goes('/bn254monitor/?view=pq'), '/PQAI')
  assert.equal(goes('/BN254Monitor#post-quantum'), '/PQAI')
  assert.equal(goes('/BN254Monitor?view=pq#chain-zcash'), '/PQAI#chain-zcash')
  assert.equal(goes('/BN254Monitor#chain-bnb-chain'), '/PQAI#chain-bnb-chain')
  assert.equal(goes('/BN254Monitor?view=pq&utm_source=x#pq-market'), '/PQAI?utm_source=x#pq-market')
  // The monitor's own links stay
  assert.equal(goes('/BN254Monitor?risk=bn254#railgun'), '/BN254Monitor?risk=bn254#railgun')
})
