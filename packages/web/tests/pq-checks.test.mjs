import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OWN_CHAINS, PQ_OVERRIDES } from '../src/home/privacy/pq.ts'
import { checkPq, parseMilestones } from '../src/home/privacy/pq-checks.ts'

const NOW = Date.parse('2026-12-17T12:00:00Z')
const PARTS = {
  accounts: 'research',
  consensus: 'research',
  legacy: 'research',
  apps: 'research',
  data: 'not-applicable',
  proofs: 'research',
  bridges: 'research',
  network: 'research'
}
const IDS = [
  'ethereum',
  'bnb-chain',
  'base',
  'zcash',
  'arbitrum',
  'polygon',
  'bitcoin',
  'solana',
  'near'
]

/** Stages as the Worker stores them, every part at research unless given */
function stages(
  changes = {},
  { generatedAt = '2026-12-17T08:46:41.749Z', checked = '2026-12-17' } = {}
) {
  return {
    fetchedAt: '2026-12-17T10:45:30.000Z',
    url: 'https://pqtracker.xyz/api/chains.json',
    generatedAt,
    chains: IDS.map(id => ({
      id,
      name: id === 'zcash' ? 'Zcash' : id,
      parts: {
        ...PARTS,
        ...(id === 'zcash' ? { consensus: 'not-applicable', accounts: 'public-testnet' } : {}),
        ...changes[id]
      },
      checked
    }))
  }
}

const NU8 = {
  id: 'zcash-nu8-mainnet',
  chainId: 'zcash',
  chainName: 'Zcash',
  milestoneType: 'Mainnet Target',
  status: 'completed',
  dateLabel: '17 Dec 2026 (block 3,685,000 at 03:33 UTC)',
  sortDate: '2026-12-17',
  timing: {
    precision: 'block',
    kind: 'estimate',
    start: '2026-12-17',
    end: '2026-12-17',
    height: 3685000
  },
  deliverable:
    'NU8 activates on Zcash Mainnet, with post-quantum transparent outputs spent with Bonsai',
  sourceUrl: 'https://github.com/zcash/zips/pull/1569',
  effects: [
    {
      scope: 'signing',
      deploymentId: 'zcash-mainnet',
      accountClassIds: ['transparent'],
      action: 'transfer'
    }
  ]
}

function milestones(...extra) {
  return parseMilestones({ milestones: [NU8, ...extra] })
}

test('PQ Tracker’s milestones are read with their type, status, date and what they bring', () => {
  const parsed = parseMilestones({
    milestones: [
      NU8,
      {
        id: 'ethereum-call',
        chainId: 'ethereum',
        milestoneType: 'Working Call',
        status: 'scheduled',
        sortDate: '2026-12-18',
        dateLabel: '18 Dec 2026 (14:00 UTC)',
        deliverable: 'PQ-CL Breakout #11',
        sourceUrl: 'javascript:alert(1)'
      },
      {
        id: 'broken',
        chainId: 'zcash',
        milestoneType: 'Mainnet Target',
        status: 'completed',
        sortDate: 'soon'
      }
    ]
  })
  assert.equal(parsed.length, 2)
  assert.deepEqual(parsed[0], {
    id: 'zcash-nu8-mainnet',
    chain: 'zcash',
    type: 'Mainnet Target',
    status: 'completed',
    dateLabel: '17 Dec 2026 (block 3,685,000 at 03:33 UTC)',
    sortDate: '2026-12-17',
    exact: true,
    deliverable: NU8.deliverable,
    source: 'https://github.com/zcash/zips/pull/1569',
    mainnetSigning: true
  })
  // A source that is not https is dropped
  assert.equal(parsed[1].source, null)
  assert.equal(parsed[1].mainnetSigning, false)
  assert.equal(parseMilestones('<!doctype html>'), null)
})

test('a done mainnet milestone with accounts still behind is flagged, unless a correction covers it', () => {
  const uncorrected = checkPq(stages(), milestones(), NOW, [])
  const behind = uncorrected.find(finding => finding.kind === 'stage-behind')
  assert.equal(behind.key, 'stage-behind:zcash-nu8-mainnet')
  assert.equal(behind.alert, true)
  assert.match(behind.message, /^Zcash: PQ Tracker marks “NU8 activates on Zcash Mainnet/)
  assert.match(behind.message, /its accounts are still Public testnet\.$/)
  assert.equal(behind.source, 'https://github.com/zcash/zips/pull/1569')

  // Our Zcash correction (Public testnet to Live on mainnet) covers it: on record, no alert
  const corrected = checkPq(stages(), milestones(), NOW, PQ_OVERRIDES)
  assert.equal(corrected.find(finding => finding.kind === 'stage-behind').alert, false)
  const active = corrected.find(finding => finding.kind === 'correction-active')
  assert.equal(active.alert, false)
  assert.equal(corrected.filter(finding => finding.alert).length, 0)
})

test('once PQ Tracker catches up, the milestone is fine and the correction asks to be removed', () => {
  const findings = checkPq(
    stages({ zcash: { accounts: 'mainnet' } }),
    milestones(),
    NOW,
    PQ_OVERRIDES
  )
  assert.equal(
    findings.some(finding => finding.kind === 'stage-behind'),
    false
  )
  const outdated = findings.find(finding => finding.kind === 'correction-outdated')
  assert.equal(outdated.alert, true)
  assert.equal(outdated.key, 'correction-outdated:zcash:accounts:mainnet')
  assert.match(outdated.message, /PQ Tracker now says Live on mainnet/)
  assert.match(outdated.message, /Remove it from PQ_OVERRIDES\.$/)
})

test('stage milestones long past their date are flagged; working calls and recent rough dates are not', () => {
  const findings = checkPq(
    stages({ zcash: { accounts: 'mainnet' } }),
    milestones(
      {
        id: 'bnb-testnet',
        chainId: 'bnb-chain',
        milestoneType: 'Testnet Target',
        status: 'scheduled',
        sortDate: '2026-12-10',
        dateLabel: '10 Dec 2026',
        timing: { precision: 'day' },
        deliverable: 'BEP-736 precompiles on Chapel'
      },
      {
        id: 'ethereum-call',
        chainId: 'ethereum',
        milestoneType: 'Working Call',
        status: 'scheduled',
        sortDate: '2026-12-01',
        deliverable: 'A call'
      },
      {
        id: 'base-q4',
        chainId: 'base',
        milestoneType: 'Mainnet Target',
        status: 'scheduled',
        sortDate: '2026-12-10',
        dateLabel: 'Q4 2026',
        deliverable: 'Native PQ signature checks'
      },
      {
        id: 'tezos-elsewhere',
        chainId: 'tezos',
        milestoneType: 'Mainnet Target',
        status: 'scheduled',
        sortDate: '2026-11-01',
        deliverable: 'Not one of our chains'
      }
    ),
    NOW,
    []
  )
  assert.deepEqual(
    findings.map(finding => finding.key),
    ['milestone-overdue:bnb-testnet']
  )
  assert.match(
    findings[0].message,
    /was due 10 Dec 2026, and PQ Tracker still shows it scheduled\.$/
  )
})

test('a chain unchecked for two weeks, or a file not regenerated for three days, is flagged', () => {
  const findings = checkPq(
    stages({}, { generatedAt: '2026-12-13T08:00:00Z', checked: '2026-12-01' }),
    [],
    NOW,
    []
  )
  const keys = findings.map(finding => finding.key)
  assert.ok(keys.includes('file-stale'))
  assert.ok(keys.includes('chain-unchecked:zcash'))
  assert.equal(keys.filter(key => key.startsWith('chain-unchecked:')).length, IDS.length)
  assert.ok(findings.every(finding => finding.alert))
})

test('an entry of ours is flagged once two weeks old, or once PQ Tracker lists the chain', () => {
  const own = [{ ...OWN_CHAINS[0], checked: '2026-12-10' }]
  const at = day => Date.parse(`${day}T12:00:00Z`)
  const run = (data, now) => checkPq(data, [], now, [], own)
  const fresh = { generatedAt: '2026-12-25T00:00:00Z', checked: '2026-12-25' }
  assert.deepEqual(run(stages({}, fresh), at('2026-12-23')), [])

  const [old, ...rest] = run(stages({}, fresh), at('2026-12-25'))
  assert.deepEqual(rest, [])
  assert.equal(old.key, 'own-unchecked:bittensor')
  assert.equal(old.alert, true)
  assert.match(old.message, /^Bittensor: we last checked our own entry on 2026-12-10\./)
  assert.equal(old.source, OWN_CHAINS[0].sources[0].url)

  const data = stages({}, fresh)
  const listed = { ...data, chains: [...data.chains, { ...data.chains[0], id: 'bittensor' }] }
  const findings = run(listed, at('2026-12-25'))
  assert.deepEqual(
    findings.map(finding => finding.key),
    ['own-listed:bittensor']
  )
  assert.match(findings[0].message, /Remove ours from OWN_CHAINS\.$/)
})

test('alerts come first, and a clean run has none', () => {
  const findings = checkPq(stages(), milestones(), NOW, PQ_OVERRIDES)
  assert.deepEqual(
    findings.map(finding => finding.alert),
    [...findings.map(finding => finding.alert)].sort((a, b) => Number(b) - Number(a))
  )
  assert.deepEqual(checkPq(stages({ zcash: { accounts: 'mainnet' } }), milestones(), NOW, []), [])
})
