// Says which chains of the quantum tracker need a fresh look. It never changes a status or a text.
//   pnpm --filter @noir-wallet/web privacy:pq-check             dates that have come due
//   pnpm --filter @noir-wallet/web privacy:pq-check --sources   also opens every source
//   pnpm --filter @noir-wallet/web privacy:pq-check --checked sui,aptos
//       after reading those chains' sources: sets their day to today and accepts the sources as
//       they are now. `--checked unchanged` does so for the chains the last check found unchanged.
// pq-sources.json keeps hashes of what each source said about quantum safety, not its words. Set
// GITHUB_TOKEN for GitHub's higher rate limit. Exit code 1 means something needs a look.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CHECKED_ON } from '../src/home/privacy/pq-checked.ts'
import { CHECKED_WITHIN, PQ_CHAINS, PQ_UPCOMING, checkedOn } from '../src/home/privacy/pq-notes.ts'
import { OTHER_PQ } from '../src/home/privacy/pq-others.ts'

const SOURCES_FILE = fileURLToPath(new URL('./pq-sources.json', import.meta.url))
const CHECKED_FILE = fileURLToPath(new URL('../src/home/privacy/pq-checked.ts', import.meta.url))
const CHAINS = [...PQ_CHAINS, ...OTHER_PQ]
const TOPIC =
  /quantum|\bpqc?\b|ml-?dsa|slh-?dsa|fn-?dsa|falcon|dilithium|sphincs|xmss|lattice|hash-based/i
const X_POST = /^https:\/\/(?:x|twitter)\.com\/[^/]+\/status\/\d+/
const GITHUB_THREAD = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/(\d+)/
const GITHUB_FILE = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+?)(?:#.*)?$/

const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 12)

/** The dates that have come due by `today` (YYYY-MM-DD), by chain */
export function dueDates(
  today,
  { chains = PQ_CHAINS, upcoming = PQ_UPCOMING, others = OTHER_PQ } = {}
) {
  const due = [
    ...chains.flatMap(({ id, hint, ahead }) =>
      [...(hint ? [hint] : []), ...ahead].map(item => [id, item.until, item.title ?? item.text])
    ),
    ...upcoming.map(item => [item.chain, item.until, item.text]),
    ...others.map(({ id, recheck, text }) => [id, recheck, text])
  ]
  return due
    .filter(([, day]) => day !== undefined && day <= today)
    .map(([id, day, text]) => ({ id, day, text }))
}

/** The sentences of a page, without markup, scripts' code and short labels */
export function sentences(html) {
  return html
    .replace(/<(style|svg|noscript)\b[^>]*>.*?<\/\1>/gis, ' ')
    .replace(/\\u003c.*?\\u003e/gi, ' ')
    .replace(/\\[nrt"]/g, ' ')
    .replace(
      /<\/?(p|li|h\d|div|td|tr|br|section|article|script|title|meta|button|a)\b[^>]*>/gi,
      '\n'
    )
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;|&#39;|&rsquo;|&apos;/g, '’')
    .replace(/&[a-z#0-9]+;/gi, ' ')
    .split(/\n|(?<=[.!?])\s|"[,:]/)
    .map(part => part.replace(/\s+/g, ' ').trim())
    .filter(part => part.length >= 30 && part.length <= 600 && !/[{}[\]$=<>;\\]/.test(part))
}

/** What a page says about quantum safety, by the hash of each sentence */
export function statements(html) {
  return new Map(
    sentences(html)
      .filter(sentence => TOPIC.test(sentence))
      .map(sentence => [hash(sentence.toLowerCase().replace(/[^a-z0-9]+/g, '')), sentence])
  )
}

/** What is new or gone since the saved reading; null when there is none to compare with */
export function compare(saved, found) {
  if (saved === undefined) return null
  const keys = saved.split(' ').filter(Boolean)
  const before = new Set(keys)
  const added = [...found].filter(([key]) => !before.has(key)).map(([, sentence]) => sentence)
  return { added, gone: keys.filter(key => !found.has(key)).length }
}

async function request(url, headers = {}) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(40_000),
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; source-check)', ...headers }
  })
  if (!response.ok) throw new Error(`answered ${response.status}`)
  return response
}

async function readSource(url) {
  // A post cannot be followed by reading it again, and X does not answer scripts
  if (X_POST.test(url)) return { problem: 'X post' }
  try {
    const thread = GITHUB_THREAD.exec(url)
    if (thread) {
      const token = process.env.GITHUB_TOKEN
      const response = await request(
        `https://api.github.com/repos/${thread[1]}/issues/${thread[2]}`,
        token ? { authorization: `Bearer ${token}` } : {}
      )
      const item = await response.json()
      const state = `${item.state}${item.pull_request?.merged_at ? ', merged' : ''}`
      const found = statements(`${item.title}\n${item.body ?? ''}`)
      found.set(hash(`state:${state}`), `Now ${state}`)
      found.set(hash(`comments:${item.comments}`), `${item.comments} comments`)
      return { found }
    }
    const file = GITHUB_FILE.exec(url)
    const response = await request(
      file ? `https://raw.githubusercontent.com/${file[1]}/${file[2]}` : url
    )
    if (/pdf/.test(response.headers.get('content-type') ?? '')) {
      const key = hash(Buffer.from(await response.arrayBuffer()))
      return { found: new Map([[key, 'The PDF is a different file']]) }
    }
    const html = await response.text()
    // A page without a word on quantum safety is worth watching, as the first one is news. One with
    // hardly any text is drawn in the browser, and would look unchanged for ever
    return sentences(html).length >= 5
      ? { found: statements(html) }
      : { problem: 'needs a browser' }
  } catch (error) {
    return { problem: error.cause?.code ?? error.message }
  }
}

async function readAll(urls) {
  const results = new Map()
  const queue = [...urls]
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let url = queue.pop(); url; url = queue.pop()) {
        let result = await readSource(url)
        if (result.problem && result.problem !== 'X post') result = await readSource(url)
        results.set(url, result)
      }
    })
  )
  return results
}

/** Sorts chains by what their sources did; only `unchanged` ones count as checked by the script */
export function sortChains(chains, saved, results) {
  const groups = { changed: [], byHand: [], unchanged: [] }
  for (const { id, name, sources } of chains) {
    const changes = []
    const problems = []
    let read = 0
    for (const { url } of sources) {
      const { found, problem } = results.get(url)
      const difference = found ? compare(saved[url], found) : null
      if (problem) problems.push(`${problem}: ${url}`)
      else if (!difference) problems.push(`not read before: ${url}`)
      else if (difference.added.length > 0 || difference.gone > 0)
        changes.push({ url, ...difference })
      else read += 1
    }
    const chain = { id, name, changes, problems }
    if (changes.length > 0) groups.changed.push(chain)
    // An X post beside a page that was read is fine: the page carries the news
    else if (read === 0 || problems.some(problem => !problem.startsWith('X post'))) {
      groups.byHand.push(chain)
    } else groups.unchanged.push(chain)
  }
  return groups
}

function saveChecked(ids, today) {
  const days = { ...CHECKED_ON, ...Object.fromEntries(ids.map(id => [id, today])) }
  const lines = Object.keys(days)
    .sort()
    .map(id => `  ${id.includes('-') ? `'${id}'` : id}: '${days[id]}'`)
  const head = readFileSync(CHECKED_FILE, 'utf8').split('= {')[0]
  writeFileSync(CHECKED_FILE, `${head}= {\n${lines.join(',\n')}\n}\n`)
}

function saveSources(saved, chains, results) {
  const next = { ...saved }
  for (const url of chains.flatMap(chain => chain.sources.map(source => source.url))) {
    const { found } = results.get(url)
    if (found) next[url] = [...found.keys()].sort().join(' ')
  }
  const known = new Set(CHAINS.flatMap(chain => chain.sources.map(source => source.url)))
  const entries = Object.entries(next).filter(([url]) => known.has(url))
  entries.sort(([a], [b]) => (a < b ? -1 : 1))
  writeFileSync(SOURCES_FILE, `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`)
}

const short = text => (text.length > 220 ? `${text.slice(0, 220)}…` : text)

async function main(args) {
  const today = new Date().toISOString().slice(0, 10)
  const saved = existsSync(SOURCES_FILE) ? JSON.parse(readFileSync(SOURCES_FILE, 'utf8')) : {}
  const due = dueDates(today)
  const at = args.indexOf('--checked')
  if (at !== -1) {
    const list = args[at + 1] ?? ''
    const named = list.split(',').filter(Boolean)
    const unknown = named.filter(id => id !== 'unchanged' && !(id in CHECKED_ON))
    if (named.length === 0 || unknown.length > 0) {
      throw new Error(`--checked needs chain ids${unknown.length ? `, not ${unknown}` : ''}`)
    }
    const all = list === 'unchanged'
    const chains = all ? CHAINS : CHAINS.filter(chain => named.includes(chain.id))
    const results = await readAll(new Set(chains.flatMap(c => c.sources.map(({ url }) => url))))
    const late = new Set(due.map(item => item.id))
    const ids = all
      ? sortChains(chains, saved, results)
          .unchanged.map(chain => chain.id)
          .filter(id => !late.has(id))
      : named
    saveChecked(ids, today)
    saveSources(
      saved,
      CHAINS.filter(chain => ids.includes(chain.id)),
      results
    )
    console.log(`Checked ${today}: ${ids.length} chains`)
    return 0
  }

  console.log(`# Post-quantum data, ${today}\n\n## Dates that have come due: ${due.length}`)
  for (const { id, day, text } of due) console.log(`- ${id} (${day}): ${short(text)}`)
  const now = Date.now()
  const late = CHAINS.filter(({ id }) => checkedOn(id, now).late)
  console.log(`\n## Not checked for over ${CHECKED_WITHIN} days: ${late.length}`)
  if (late.length > 0) console.log(late.map(chain => chain.id).join(', '))
  if (!args.includes('--sources')) return due.length + late.length > 0 ? 1 : 0

  const results = await readAll(new Set(CHAINS.flatMap(c => c.sources.map(({ url }) => url))))
  const { changed, byHand, unchanged } = sortChains(CHAINS, saved, results)
  console.log(`\n## Sources that changed: ${changed.length} chains`)
  for (const { id, changes, problems } of changed) {
    console.log(`- ${id}`)
    for (const { url, added, gone } of changes) {
      console.log(`  - ${url} (${added.length} new, ${gone} gone)`)
      for (const sentence of added.slice(0, 5)) console.log(`    + ${short(sentence)}`)
    }
    for (const problem of problems) console.log(`  - ${problem}`)
  }
  console.log(`\n## To read by hand: ${byHand.length} chains`)
  for (const { id, problems } of byHand) console.log(`- ${id}: ${problems.join('; ')}`)
  console.log(`\n## Unchanged: ${unchanged.length} chains\n${unchanged.map(c => c.id).join(', ')}`)
  return due.length + late.length + changed.length + byHand.length > 0 ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main(process.argv.slice(2))
}
