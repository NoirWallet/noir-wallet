import { UpstreamError, withDeadline } from './upstream'

export const MULTICHAIN_TIMEOUT_MS = 25_000
export const SPLIT_CONCURRENCY = 3

export function isGroupCursor(value: unknown): value is string {
  return typeof value === 'string' && /^g:[0-9a-f-]{36}$/.test(value)
}

async function cursorKey(origin: string, scope: readonly unknown[], cursor: string) {
  const input = new TextEncoder().encode(JSON.stringify([scope, cursor]))
  const digest = await crypto.subtle.digest('SHA-256', input)
  const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(
    ''
  )
  return `${origin}/.history-pages/${key}`
}

interface GroupQuery<Chain> {
  readonly origin: string
  readonly scope: readonly unknown[]
  readonly chains: readonly Chain[]
  readonly groupSize: number
  readonly pageSize: number
  readonly cursor?: string
}

async function runConcurrent(
  indices: readonly number[],
  signal: AbortSignal,
  run: (index: number) => Promise<void>
) {
  let position = 0
  async function readNext() {
    while (position < indices.length && !signal.aborted) await run(indices[position++])
  }
  await Promise.all(Array.from({ length: Math.min(indices.length, SPLIT_CONCURRENCY) }, readNext))
}

export async function readHistoryGroups<
  Chain,
  Page extends { items: readonly unknown[]; nextCursor?: string }
>(
  query: GroupQuery<Chain>,
  signal: AbortSignal,
  read: (
    chains: readonly Chain[],
    limit: number,
    cursor: string | undefined,
    active: AbortSignal
  ) => Promise<Page>,
  preferSingle?: (chain: Chain, limit: number, active: AbortSignal) => Promise<Page | undefined>
) {
  const { chains, groupSize, pageSize, cursor, origin } = query
  const scope = [...query.scope, chains, groupSize, pageSize]
  const indices = chains.map((_, index) => index)
  const singles = new Map<number, Page>()
  const share = (index: number, count: number) =>
    Math.max(1, Math.floor(pageSize / count) + Number(index < pageSize % count))
  const started = Date.now()
  let singleIndices: number[] = []
  let stored: unknown
  if (cursor) {
    const cache = await caches.open('history-pages')
    const response = await cache.match(await cursorKey(origin, scope, cursor))
    if (!response) throw new UpstreamError(410, 'History cursor expired')
    stored = await response.json()
    if (preferSingle) {
      if (
        !Array.isArray(stored) ||
        stored.length !== 2 ||
        !Array.isArray(stored[0]) ||
        !stored[0].every(
          (index: unknown, position: number, list: number[]) =>
            typeof index === 'number' &&
            indices.includes(index) &&
            (!position || index > list[position - 1])
        )
      ) {
        throw new UpstreamError(410, 'Invalid history cursor')
      }
      singleIndices = stored[0]
      stored = stored[1]
    }
  } else if (preferSingle) {
    try {
      await withDeadline(signal, 10_000, active =>
        runConcurrent(indices, active, async index => {
          const page = await preferSingle(chains[index], share(index, chains.length), active)
          if (page) singles.set(index, page)
        })
      )
    } catch (error) {
      if (signal.aborted || !(error instanceof UpstreamError && error.status === 504)) throw error
    }
    singleIndices = indices.filter(index => singles.has(index))
  }
  const groups = singleIndices.map(index => [index])
  const remaining = indices.filter(index => !singleIndices.includes(index))
  for (let index = 0; index < remaining.length; index += groupSize)
    groups.push(remaining.slice(index, index + groupSize))
  const count = groups.length
  if (
    cursor &&
    (!Array.isArray(stored) ||
      stored.length !== count ||
      !stored.every(token => token === null || typeof token === 'string'))
  ) {
    throw new UpstreamError(410, 'Invalid history cursor')
  }
  const tokens: (string | null)[] = Array.isArray(stored) ? stored : Array(count).fill('')
  const pending = tokens
    .flatMap((token, index) => (token === null ? [] : [index]))
    .sort((left, right) => Number(Boolean(tokens[left])) - Number(Boolean(tokens[right])))
    .slice(0, pageSize)
  const pages: Page[] = []
  const stop = new AbortController()
  await withDeadline(signal, MULTICHAIN_TIMEOUT_MS - (Date.now() - started), async deadline => {
    const active = AbortSignal.any([deadline, stop.signal])
    try {
      await runConcurrent(pending, active, async index => {
        const group = groups[index]
        const limit = preferSingle
          ? group.reduce((sum, position) => sum + share(position, chains.length), 0)
          : share(index, count)
        const page =
          singles.get(group[0]) ??
          (await read(
            group.map(position => chains[position]),
            limit,
            tokens[index] || undefined,
            active
          ))
        tokens[index] = page.nextCursor ?? null
        pages[index] = page
      })
    } finally {
      stop.abort()
    }
  })

  let nextCursor: string | undefined
  if (tokens.some(token => token !== null)) {
    nextCursor = `g:${crypto.randomUUID()}`
    const cache = await caches.open('history-pages')
    await cache.put(
      await cursorKey(origin, scope, nextCursor),
      new Response(JSON.stringify(preferSingle ? [singleIndices, tokens] : tokens), {
        headers: { 'Cache-Control': 'max-age=600' }
      })
    )
  }
  return { pages: pending.map(index => pages[index]), nextCursor }
}
