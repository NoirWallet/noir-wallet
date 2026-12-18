// A local check of how current the BN254 monitor's post-quantum data is. Nothing is deployed:
// run it whenever you like,
//   pnpm --filter @noir-wallet/web privacy:pq-check            (add --open, --days 14)
// It reads only sources that allow it: our privacy-data Worker, PQ Tracker's public files (its
// terms allow reuse with credit, https://pqtracker.xyz/legal/terms/#reuse) and GitHub's official
// API (set GITHUB_TOKEN for a higher rate limit). DefiLlama is never fetched: its terms forbid
// automated access outside its paid API, so the report only lists what to compare on its page
// by hand, and --open opens that page in your browser.
// Exit code 1 means something needs a look.
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseMarket } from '../src/home/privacy/market.ts'
import {
  COMING_SOON,
  NOIR_CHAINS,
  OWN_CHAINS,
  PQTRACKER_URL,
  PQ_OVERRIDES,
  addOwnChains,
  applyOverrides,
  parsePqTracker,
  partLabel
} from '../src/home/privacy/pq.ts'
import {
  CHAIN_CHECKED_WITHIN,
  PQTRACKER_MILESTONES_URL,
  checkPq,
  parseMilestones
} from '../src/home/privacy/pq-checks.ts'

const WORKER = 'https://noir-privacy-data.aidai524.workers.dev'
const PQTRACKER_UPDATES_URL = 'https://pqtracker.xyz/api/updates.json'
const DEFILLAMA_PAGE = 'https://defillama.com/quantum-readiness'
const PQ_TAB = 'https://www.zknoir.com/BN254Monitor?view=pq'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Each source the Worker reads, how often, and when its copy counts as late (two runs missed) */
export const SOURCES = [
  { key: 'coingecko', label: 'Prices (CoinGecko)', every: '5 min', lateAfter: 15 * MINUTE },
  { key: 'defillama', label: 'TVL (DefiLlama API)', every: '15 min', lateAfter: 45 * MINUTE },
  { key: 'zecstats', label: 'Zcash pools (ZecStats)', every: '15 min', lateAfter: 45 * MINUTE },
  { key: 'pq', label: 'PQ stages (PQ Tracker)', every: '15 min', lateAfter: 45 * MINUTE },
  { key: 'bonsai', label: 'Quantum-Safe ZEC switch', every: '15 min', lateAfter: 45 * MINUTE },
  { key: 'flows', label: 'Net flows (DefiLlama API)', every: '1 h', lateAfter: 3 * HOUR }
]
/** PQ Tracker may regenerate its file just after our last read; later than this, we are behind */
const SYNC_GRACE = 30 * MINUTE
/** The Worker's own check runs hourly */
const CHECK_LATE_AFTER = 2 * HOUR

/** How DefiLlama names our chains on its page, for the by-hand comparison */
export const DEFILLAMA_NAMES = {
  ethereum: 'Ethereum',
  'bnb-chain': 'BSC',
  base: 'Base',
  zcash: 'Zcash',
  arbitrum: 'Arbitrum',
  polygon: 'Polygon',
  bitcoin: 'Bitcoin',
  solana: 'Solana',
  near: 'Near',
  bittensor: 'Bittensor'
}

/** Busy repositories whose pull requests are mostly not about post-quantum work */
const MIXED_REPOS = new Set([
  'ethereum/EIPs',
  'ethereum/consensus-specs',
  'bitcoin/bips',
  'bnb-chain/BEPs',
  'near/NEPs',
  'solana-foundation/solana-improvement-documents',
  'zcash/zips'
])
const PQ_WORDS =
  /quantum|\bpq|ml-?dsa|slh-?dsa|falcon|sphincs|xmss|lamport|winternitz|bonsai|shrincs|hash-based|lattice|nu8|bip-?36[01]|amber|xiphos/i

export function ago(time, now) {
  const minutes = Math.round((now - Date.parse(time)) / MINUTE)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

/** Whether our copy of a source is late: missing, or older than two missed runs */
export function sourceLate(source, document, now) {
  const read = document?.[source.key]?.fetchedAt
  return !read || now - Date.parse(read) > source.lateAfter
}

/** Whether our copy of PQ Tracker's file is behind the file PQ Tracker serves now */
export function copyBehind(ours, theirs, now) {
  return ours !== theirs && now - Date.parse(theirs) > SYNC_GRACE
}

/** Pull requests worth a look: merged in the window, and about post-quantum work in busy repos */
export function relevantPulls(repo, pulls, since) {
  return pulls.filter(
    pull =>
      pull.merged_at &&
      Date.parse(pull.merged_at) >= since &&
      (!MIXED_REPOS.has(repo) || PQ_WORDS.test(pull.title))
  )
}

async function json(url, headers = {}) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'noir-pq-freshness', ...headers },
    signal: AbortSignal.timeout(30_000)
  })
  if (!response.ok) {
    const error = new Error(`${url} answered ${response.status}`)
    error.status = response.status
    error.headers = response.headers
    throw error
  }
  return response.json()
}

function line(text = '') {
  console.log(text)
}

function day(time) {
  return new Date(time).toUTCString().slice(5, 11)
}

function pad(text, width) {
  const value = String(text)
  return value.length >= width ? `${value.slice(0, width - 1)}… ` : value.padEnd(width)
}

async function github(path) {
  const token = process.env.GITHUB_TOKEN
  return json(`https://api.github.com${path}`, {
    Accept: 'application/vnd.github+json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  })
}

async function main() {
  const args = process.argv.slice(2)
  const days = Number(args[args.indexOf('--days') + 1]) || 7
  const open = args.includes('--open')
  const now = Date.now()
  const since = now - days * DAY
  const watched = [...NOIR_CHAINS, ...COMING_SOON]
  const problems = []

  line(
    `Noir post-quantum data check · ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`
  )

  // 1. Our copy, as the privacy-data Worker serves it
  line('\n1. Our sync (privacy-data Worker)')
  let document = null
  try {
    document = parseMarket(await json(`${WORKER}/api/privacy`))
  } catch (error) {
    problems.push(`The Worker did not answer: ${error.message}`)
  }
  for (const source of SOURCES) {
    const read = document?.[source.key]?.fetchedAt
    const late = sourceLate(source, document, now)
    if (late) problems.push(`${source.label} is late`)
    line(
      `   ${pad(source.label, 28)}${pad(read ? `read ${ago(read, now)}` : 'missing', 18)}${late ? 'LATE' : 'ok  '}  (every ${source.every})`
    )
  }

  // 2. PQ Tracker now, and whether our copy has caught up
  line('\n2. PQ Tracker now')
  let raw = null
  let tracker = null
  let milestones = null
  let updates = []
  try {
    raw = await json(PQTRACKER_URL)
    tracker = parsePqTracker(raw, new Date(now).toISOString())
    if (!tracker)
      problems.push(
        'PQ Tracker’s chains file has something our parser refuses (a new stage, or a missing chain): the Worker keeps its last good copy until pq.ts is updated'
      )
  } catch (error) {
    problems.push(`PQ Tracker’s chains file did not load: ${error.message}`)
  }
  try {
    milestones = parseMilestones(await json(PQTRACKER_MILESTONES_URL))
  } catch (error) {
    problems.push(`PQ Tracker’s milestones did not load: ${error.message}`)
  }
  try {
    const value = await json(PQTRACKER_UPDATES_URL)
    updates = Array.isArray(value.updates) ? value.updates : []
  } catch {
    // Only shown for context
  }
  if (tracker) {
    const ours = document?.pq?.generatedAt
    const behind = ours ? copyBehind(ours, tracker.generatedAt, now) : true
    if (behind) problems.push('Our copy of PQ Tracker is behind the file it serves now')
    line(
      `   PQ Tracker’s file:  generated ${tracker.generatedAt.slice(0, 16).replace('T', ' ')} UTC (${ago(tracker.generatedAt, now)})`
    )
    line(
      `   Our copy:           ${ours ? `generated ${ours.slice(0, 16).replace('T', ' ')} UTC` : 'none'}  ${behind ? 'BEHIND' : ours === tracker.generatedAt ? '✓ same file' : '(PQ Tracker just updated; the next sync takes it)'}`
    )
  }

  // 3. The self-check, run here on PQ Tracker's current files, and the Worker's last run
  line('\n3. Self-check (PQ Tracker’s stages against its own milestones)')
  if (tracker && milestones) {
    const findings = checkPq(tracker, milestones, now)
    const alerts = findings.filter(finding => finding.alert)
    for (const finding of alerts) problems.push(finding.message)
    if (findings.length === 0) line('   Nothing to look at.')
    for (const finding of findings) {
      line(
        `   ${finding.alert ? 'ALERT' : 'note '} ${finding.message}${finding.source ? `\n         ${finding.source}` : ''}`
      )
    }
  }
  try {
    const checks = await json(`${WORKER}/api/privacy/pq-checks`)
    if (checks.checkedAt) {
      const late = now - Date.parse(checks.checkedAt) > CHECK_LATE_AFTER
      if (late) problems.push('The Worker’s hourly self-check has not run lately')
      line(
        `   The Worker last ran it ${ago(checks.checkedAt, now)}: ${checks.findings.filter(finding => finding.alert).length} alert(s)${late ? '  LATE' : ''}`
      )
    } else {
      line('   The Worker has not run it yet.')
    }
  } catch {
    line('   The Worker’s self-check could not be read.')
  }

  // 4. Our chains as the tab shows them
  line('\n4. Our chains on the post-quantum tab')
  if (tracker) {
    const { data, applied } = applyOverrides(tracker, PQ_OVERRIDES)
    const { added } = addOwnChains(data)
    const row = (chain, mark = '') => {
      const next = [chain.next.label, chain.next.date].filter(Boolean).join(' · ')
      line(
        `   ${pad(chain.name, 18)}${pad(partLabel(chain.parts.accounts, 'accounts') + mark, 18)}${pad(partLabel(chain.parts.consensus, 'consensus'), 16)}${pad(day(`${chain.checked}T00:00:00Z`), 9)}${next}`
      )
    }
    line(
      `   ${pad('Chain', 18)}${pad('Accounts', 18)}${pad('Consensus', 16)}${pad('Checked', 9)}Next milestone`
    )
    for (const id of watched) {
      const chain = data.chains.find(item => item.id === id)
      if (!chain) continue
      const corrected = applied.some(
        override => override.chain === id && override.part === 'accounts'
      )
      row(chain, corrected ? ' *' : '')
    }
    for (const chain of added) row(chain, ' +')
    for (const override of applied) {
      line(
        `   * corrected from a primary source (PQ Tracker says ${partLabel(override.was, override.part)}): ${override.source}`
      )
    }
    for (const chain of added) {
      const due = Date.parse(`${chain.checked}T00:00:00Z`) + CHAIN_CHECKED_WITHIN
      line(
        `   + our own entry, as PQ Tracker does not list it yet; check it again by ${day(due)}: ${chain.sources[0]?.url}`
      )
    }
  }

  // 5. What PQ Tracker logged lately for our chains
  line(`\n5. PQ Tracker updates for our chains, last ${Math.min(days, 3)} days`)
  const recent = updates
    .filter(
      update =>
        watched.includes(update.chainId) &&
        Date.parse(`${update.date}T00:00:00Z`) >= now - Math.min(days, 3) * DAY
    )
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
  if (recent.length === 0) line('   None.')
  for (const update of recent.slice(0, 12)) {
    line(
      `   ${pad(day(`${update.date}T00:00:00Z`), 8)}${pad(update.chainName ?? update.chainId, 16)}${String(update.headline ?? '').slice(0, 100)}`
    )
  }
  if (recent.length > 12)
    line(`   … and ${recent.length - 12} more: https://pqtracker.xyz/updates/`)

  // 6. Primary sources: the repositories PQ Tracker itself watches for our chains
  line(`\n6. Activity in the chains’ own repositories, last ${days} days (GitHub)`)
  const repos = (raw?.chains ?? [])
    .filter(chain => watched.includes(chain.id))
    .flatMap(chain =>
      (chain.repos ?? [])
        .filter(repo => ['releases', 'prs', 'commits'].includes(repo.watch))
        .map(repo => ({ chain: chain.name, repo: repo.repo, watch: repo.watch }))
    )
  let shown = 0
  for (const { chain, repo, watch } of repos) {
    try {
      let items = []
      if (watch === 'releases') {
        const releases = await github(`/repos/${repo}/releases?per_page=5`)
        items = releases
          .filter(release => release.published_at && Date.parse(release.published_at) >= since)
          .map(
            release => `${day(release.published_at)}  release ${release.name || release.tag_name}`
          )
      } else if (watch === 'prs') {
        const pulls = await github(
          `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`
        )
        items = relevantPulls(repo, pulls, since).map(
          pull => `${day(pull.merged_at)}  merged “${pull.title}”`
        )
      } else {
        const commits = await github(
          `/repos/${repo}/commits?per_page=5&since=${new Date(since).toISOString()}`
        )
        items = commits.length
          ? [
              `${day(commits[0].commit.committer.date)}  ${commits.length}${commits.length === 5 ? '+' : ''} commit(s)`
            ]
          : []
      }
      // The date leads, so a long title is what gets cut; a title seen twice shows once
      for (const item of [...new Set(items)].slice(0, 3)) {
        line(`   ${pad(chain, 16)}${pad(repo, 34)}${item.slice(0, 100)}`)
        shown += 1
      }
    } catch (error) {
      if (error.status === 403 || error.status === 429) {
        line('   GitHub’s rate limit was reached; set GITHUB_TOKEN to read the rest.')
        break
      }
      line(`   ${pad(chain, 16)}${pad(repo, 34)}could not be read (${error.message})`)
    }
  }
  if (shown === 0) line('   Nothing new.')
  line(
    '   New activity is a hint, not a stage: check it against PQ Tracker before changing anything.'
  )

  // 7. DefiLlama, by hand
  line('\n7. Compare by hand on DefiLlama (not fetched: its terms forbid automated access)')
  line(`   ${DEFILLAMA_PAGE}`)
  const rows = [...watched, ...OWN_CHAINS.map(chain => chain.id)]
  line(`   Rows: ${rows.map(id => DEFILLAMA_NAMES[id]).join(', ')}`)
  line(
    '   Its "Post-Quantum Stage" is about transaction signatures: compare it with Accounts in part 4.'
  )
  line(`   The tab: ${PQ_TAB}`)
  if (open) spawn('open', [DEFILLAMA_PAGE, PQ_TAB], { stdio: 'ignore', detached: true }).unref()

  line(
    problems.length === 0
      ? '\nResult: everything is current.'
      : `\nResult: ${problems.length} thing(s) to look at:\n${problems.map(problem => `   - ${problem}`).join('\n')}`
  )
  process.exitCode = problems.length === 0 ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main()
