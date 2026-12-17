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
  ) => Promise<Page>
) {
  const { chains, groupSize, pageSize, cursor, origin } = query
  const scope = [...query.scope, chains, groupSize, pageSize]
  const count = Math.ceil(chains.length / groupSize)
  let tokens: (string | null)[] = Array(count).fill('')
  if (cursor) {
    const cache = await caches.open('history-pages')
    const response = await cache.match(await cursorKey(origin, scope, cursor))
    if (!response) throw new UpstreamError(410, 'History cursor expired')
    const stored: unknown = await response.json()
    if (
      !Array.isArray(stored) ||
      stored.length !== count ||
      !stored.every(token => token === null || typeof token === 'string')
    ) {
      throw new UpstreamError(410, 'Invalid history cursor')
    }
    tokens = stored
  }

  const pending = tokens
    .flatMap((token, index) => (token === null ? [] : [index]))
    .sort((left, right) => Number(Boolean(tokens[left])) - Number(Boolean(tokens[right])))
    .slice(0, pageSize)
  const pages: Page[] = []
  let position = 0
  const stop = new AbortController()
  await withDeadline(signal, MULTICHAIN_TIMEOUT_MS, async deadline => {
    const active = AbortSignal.any([deadline, stop.signal])
    async function readNext() {
      while (position < pending.length && !active.aborted) {
        const index = pending[position++]
        const group = chains.slice(index * groupSize, (index + 1) * groupSize)
        const limit = Math.max(1, Math.floor(pageSize / count) + Number(index < pageSize % count))
        const page = await read(group, limit, tokens[index] || undefined, active)
        tokens[index] = page.nextCursor ?? null
        pages[index] = page
      }
    }
    try {
      await Promise.all(
        Array.from({ length: Math.min(pending.length, SPLIT_CONCURRENCY) }, readNext)
      )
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
      new Response(JSON.stringify(tokens), {
        headers: { 'Cache-Control': 'max-age=600' }
      })
    )
  }
  return { pages: pending.map(index => pages[index]), nextCursor }
}
