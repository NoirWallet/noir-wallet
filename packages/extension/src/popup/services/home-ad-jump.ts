export type HomeAdJump =
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'internal'; readonly path: string }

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
const PLACEHOLDER_PATTERN = /<[^>]*>/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch {
    return undefined
  }
}

function readInternalUrl(path: string): URL | null {
  if (!path.startsWith('/') || path.startsWith('//')) return null
  try {
    const url = new URL(path, INTERNAL_BASE)
    if (url.origin !== INTERNAL_BASE) return null
    return url
  } catch {
    return null
  }
}

function isAllowlistedInternalPath(path: string): boolean {
  const url = readInternalUrl(path)
  return url !== null && INTERNAL_PATHS.has(url.pathname)
}

function hasAccountPlaceholders(path: string): boolean {
  return path.includes('walletId=<walletId>') && path.includes('accountId=<accountId>')
}

export function parseHomeAdJump(value: unknown): HomeAdJump | null {
  if (typeof value !== 'string') return null
  const jump = value.trim()
  if (!jump) return null

  const external = readHttpsUrl(jump)
  if (external) return { kind: 'external', url: external }

  try {
    new URL(jump)
    return null
  } catch {}

  if (!isAllowlistedInternalPath(jump) || !hasAccountPlaceholders(jump)) return null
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
  if (PLACEHOLDER_PATTERN.test(resolved) || resolved.includes('<') || resolved.includes('>')) {
    return null
  }
  return isAllowlistedInternalPath(resolved) ? resolved : null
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

function readHomeAd(
  value: unknown,
  nowSeconds: number
): { ad: HomeAd; ranking: number | null } | null {
  if (!isRecord(value) || !isWithinShowWindow(value, nowSeconds)) return null
  const title = typeof value.title === 'string' ? value.title.trim() : ''
  const text = typeof value.text === 'string' ? value.text.trim() : ''
  const imageUrl = readImageUrl(value)
  const jump = parseHomeAdJump(value.jump_url)
  if (!title || !text || !imageUrl || !jump) return null
  return { ad: { title, text, imageUrl, jump }, ranking: readRanking(value.ranking) }
}

export function parseHomeAdList(
  value: unknown,
  nowSeconds = Math.floor(Date.now() / 1000)
): HomeAd[] {
  if (!Array.isArray(value)) return []
  const parsed: { ad: HomeAd; ranking: number | null; index: number }[] = []
  for (let index = 0; index < value.length; index += 1) {
    const item = readHomeAd(value[index], nowSeconds)
    if (item) parsed.push({ ...item, index })
  }
  parsed.sort((left, right) => {
    if (left.ranking === null && right.ranking === null) return left.index - right.index
    if (left.ranking === null) return 1
    if (right.ranking === null) return -1
    if (left.ranking !== right.ranking) return left.ranking - right.ranking
    return left.index - right.index
  })
  return parsed.map(item => item.ad)
}

export function parseLoadedHomeAd(value: unknown): LoadedHomeAd | null {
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
  const jump =
    value.jump.kind === 'external'
      ? parseHomeAdJump(value.jump.url)
      : value.jump.kind === 'internal'
        ? parseHomeAdJump(value.jump.path)
        : null
  if (!title || !text || !imageUrl || !jump) return null
  return { title, text, imageUrl, jump, imageSrc: value.imageSrc }
}

export function parseLoadedHomeAdList(value: unknown): LoadedHomeAd[] {
  if (!Array.isArray(value)) return []
  const ads: LoadedHomeAd[] = []
  for (const entry of value) {
    const ad = parseLoadedHomeAd(entry)
    if (ad) ads.push(ad)
  }
  return ads
}
