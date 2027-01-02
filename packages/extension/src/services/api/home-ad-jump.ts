import { compareVersions } from '@/core/extension-update/policy'
import { isRecord } from '@/lib/record'

export type HomeAdJump =
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'internal'; readonly path: string; readonly minVersion?: string }

export interface HomeAd {
  readonly title: string
  readonly text: string
  readonly imageUrl: string
  readonly jump: HomeAdJump
}

export interface LoadedHomeAd extends HomeAd {
  readonly imageSrc: string
}

const INTERNAL_PATHS = new Set(['/export-private-key', '/near-access-keys'])
const INTERNAL_BASE = 'https://home-ad.invalid'

function readHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

function matchesAccountRoute(path: string, walletId: string, accountId: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//')) return false
  try {
    const url = new URL(path, INTERNAL_BASE)
    const wallets = url.searchParams.getAll('walletId')
    const accounts = url.searchParams.getAll('accountId')
    return (
      url.origin === INTERNAL_BASE &&
      INTERNAL_PATHS.has(url.pathname) &&
      wallets.length === 1 &&
      wallets[0] === walletId &&
      accounts.length === 1 &&
      accounts[0] === accountId
    )
  } catch {
    return false
  }
}

export function parseHomeAdJump(value: unknown): HomeAdJump | null {
  if (typeof value !== 'string') return null
  const jump = value.trim()
  if (!jump) return null

  const external = readHttpsUrl(jump)
  if (external) return { kind: 'external', url: external }

  if (!matchesAccountRoute(jump, '<walletId>', '<accountId>')) return null
  return { kind: 'internal', path: jump }
}

export function resolveHomeAdInternalPath(
  path: string,
  walletId: string | null | undefined,
  accountId: string | null | undefined
): string | null {
  if (!walletId || !accountId) return null
  const resolved = path
    .split('<walletId>')
    .join(encodeURIComponent(walletId))
    .split('<accountId>')
    .join(encodeURIComponent(accountId))
  if (resolved.includes('<') || resolved.includes('>')) {
    return null
  }
  return matchesAccountRoute(resolved, walletId, accountId) ? resolved : null
}

function readShowBound(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return value
}

function isWithinShowWindow(entry: Record<string, unknown>, nowSeconds: number): boolean {
  const start = readShowBound(entry.show_start_time)
  const end = readShowBound(entry.show_end_time)
  if (start === null || end === null) return false
  if (start !== 0 && nowSeconds < start) return false
  if (end !== 0 && nowSeconds > end) return false
  return true
}

function readRanking(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readImageUrl(entry: Record<string, unknown>): string | undefined {
  return readHttpsUrl(entry.image_mobile_url) ?? readHttpsUrl(entry.image_url)
}

function versionedInternalJump(
  jump: HomeAdJump | null,
  minVersion: unknown,
  currentVersion: string | undefined
): HomeAdJump | null {
  if (
    jump?.kind !== 'internal' ||
    typeof minVersion !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(minVersion) ||
    !currentVersion ||
    !(compareVersions(currentVersion, minVersion) >= 0)
  )
    return null
  return { ...jump, minVersion }
}

function readAdJump(entry: Record<string, unknown>, currentVersion?: string): HomeAdJump | null {
  const jump = parseHomeAdJump(entry.jump_url)
  const type = entry.jump_type
  if (type === undefined) return jump
  if (type === 'normal') return jump?.kind === 'external' ? jump : null
  if (typeof type !== 'string' || !type.startsWith('internal,')) return null
  return versionedInternalJump(jump, type.slice('internal,'.length), currentVersion)
}

function readHomeAd(
  value: unknown,
  nowSeconds: number,
  currentVersion?: string
): { ad: HomeAd; ranking: number | null } | null {
  if (!isRecord(value) || !isWithinShowWindow(value, nowSeconds)) return null
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const text = typeof value.text === 'string' ? value.text.trim() : ''
  const imageUrl = readImageUrl(value)
  const jump = readAdJump(value, currentVersion)
  if (!imageUrl || !jump) return null
  return { ad: { title, text, imageUrl, jump }, ranking: readRanking(value.ranking) }
}

export function parseHomeAdList(
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000),
  currentVersion?: string
): HomeAd[] {
  if (!Array.isArray(value)) return []
  const parsed: { ad: HomeAd; ranking: number | null }[] = []
  for (const entry of value) {
    const item = readHomeAd(entry, nowSeconds, currentVersion)
    if (item) parsed.push(item)
  }
  parsed.sort((left, right) => {
    if (left.ranking === null) return right.ranking === null ? 0 : 1
    if (right.ranking === null) return -1
    return left.ranking - right.ranking
  })
  return parsed.map(item => item.ad)
}

function parseLoadedHomeAd(value: unknown, currentVersion?: string): LoadedHomeAd | null {
  if (
    !isRecord(value) ||
    typeof value.imageSrc !== 'string' ||
    !value.imageSrc.startsWith('data:image/') ||
    typeof value.title !== 'string' ||
    typeof value.text !== 'string' ||
    typeof value.imageUrl !== 'string' ||
    !isRecord(value.jump)
  ) {
    return null
  }
  const title = value.title.trim()
  const text = value.text.trim()
  const imageUrl = readHttpsUrl(value.imageUrl)
  const cached = value.jump
  const parsed = parseHomeAdJump(cached.kind === 'external' ? cached.url : cached.path)
  if (!parsed || parsed.kind !== cached.kind) return null
  const jump =
    parsed.kind === 'internal' && cached.minVersion !== undefined
      ? versionedInternalJump(parsed, cached.minVersion, currentVersion)
      : parsed
  if (!imageUrl || !jump) return null
  return { title, text, imageUrl, jump, imageSrc: value.imageSrc }
}

export function parseLoadedHomeAdList(value: unknown, currentVersion?: string): LoadedHomeAd[] {
  if (!Array.isArray(value)) return []
  const ads: LoadedHomeAd[] = []
  for (const entry of value) {
    const ad = parseLoadedHomeAd(entry, currentVersion)
    if (ad) ads.push(ad)
  }
  return ads
}
