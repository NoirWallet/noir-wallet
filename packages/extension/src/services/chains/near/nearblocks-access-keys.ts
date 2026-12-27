import {
  resolveNearBlocksMlDsaPublicKey,
  nearBlocksApiOrigin,
  type NearMlDsaPublicKeyLookup
} from '@/core/chains/near/access-keys/nearblocks-public-key'
import { parseNearBlocksAccountKeyBlocks } from '@/core/chains/near/access-keys/nearblocks-account-keys'
import { request } from '@/lib/fetch'

export function resolveMlDsaPublicKey(input: NearMlDsaPublicKeyLookup) {
  return resolveNearBlocksMlDsaPublicKey(input, url =>
    request(url, { timeoutMs: 15_000, maxBytes: 256 * 1024 })
  )
}

const ACCOUNT_KEY_PAGE_BYTES = 1024 * 1024
const ACCOUNT_KEY_PAGE_TIMEOUT_MS = 8_000

export async function readAccountKeyBlocks(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly accountId: string
}): Promise<Readonly<Record<string, number>>> {
  const blocks: Record<string, number> = {}
  try {
    const origin = nearBlocksApiOrigin(input.network)
    let url: string | null = `${origin}/v3/accounts/${encodeURIComponent(input.accountId)}/keys`
    const seen = new Set<string>()
    for (let page = 0; page < 5 && url; page += 1) {
      if (seen.has(url)) break
      seen.add(url)
      let payload: unknown
      try {
        payload = await request(url, {
          timeoutMs: ACCOUNT_KEY_PAGE_TIMEOUT_MS,
          maxBytes: ACCOUNT_KEY_PAGE_BYTES
        })
      } catch {
        break
      }
      const parsed = parseNearBlocksAccountKeyBlocks(payload)
      for (const [publicKey, height] of Object.entries(parsed)) {
        const current = blocks[publicKey]
        if (current === undefined || height > current) blocks[publicKey] = height
      }
      if (page === 4) break
      url = nextAccountKeysUrl(payload, url, origin)
    }
  } catch {
    return {}
  }
  return blocks
}

function nextAccountKeysUrl(payload: unknown, current: string, origin: string): string | null {
  if (!isRecord(payload)) return null
  const link = nextLink(payload)
  if (link) {
    let next: URL
    try {
      next = new URL(link, current)
    } catch {
      return cursorUrl(payload, current)
    }
    if (next.origin !== origin || next.href === current) return null
    return next.href
  }
  return cursorUrl(payload, current)
}

function nextLink(value: Readonly<Record<string, unknown>>): string | null {
  const links = isRecord(value.links) ? value.links : null
  const candidates = [links?.next, value.next, value.next_page, value.link]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const trimmed = candidate.trim()
    if (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('/')
    ) {
      return trimmed
    }
  }
  return null
}

function cursorUrl(value: Readonly<Record<string, unknown>>, current: string): string | null {
  const meta = isRecord(value.meta) ? value.meta : null
  const candidates = [value.cursor, value.next_cursor, meta?.cursor, meta?.next_cursor]
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const cursor = candidate.trim()
    if (cursor.length === 0 || cursor.length > 2048) continue
    if (cursor.includes('://') || cursor.startsWith('/') || /[\r\n]/.test(cursor)) continue
    let next: URL
    try {
      next = new URL(current)
    } catch {
      return null
    }
    next.searchParams.set('cursor', cursor)
    if (next.href === current) return null
    return next.href
  }
  return null
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
