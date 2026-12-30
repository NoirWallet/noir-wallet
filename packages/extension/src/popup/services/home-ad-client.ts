import { DedupPromise } from '@/lib/async-utils'
import { PUBLIC_ASSET_OPTIONS, request } from '@/lib/fetch'
import {
  parseHomeAdList,
  parseLoadedHomeAdList,
  type HomeAd,
  type LoadedHomeAd
} from './home-ad-jump'

export type { HomeAd, HomeAdJump, LoadedHomeAd } from './home-ad-jump'

const HOME_AD_URL = `${__SERVICE_CONFIG__.noirApiUrl}/v1/ad`
const CACHE_KEY =
  __SERVICE_CONFIG__.environment === 'staging' ? 'home_ad_cache_staging_v2' : 'home_ad_cache_v2'
const REQUEST_OPTIONS = { ...PUBLIC_ASSET_OPTIONS, timeoutMs: 10_000 }

const refresh = new DedupPromise<readonly LoadedHomeAd[]>()
let cacheReady: Promise<void> | undefined
let cachedAds: readonly LoadedHomeAd[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function fetchHomeAds(): Promise<HomeAd[]> {
  const response = await request(HOME_AD_URL, {
    ...REQUEST_OPTIONS,
    maxBytes: 256 * 1024
  })
  if (!isRecord(response) || response.code !== 0 || !Array.isArray(response.data)) {
    throw new Error('Invalid home banner response')
  }
  return parseHomeAdList(response.data, Math.floor(Date.now() / 1000), __APP_VERSION__)
}

async function loadImage(url: string): Promise<string> {
  const response = await request(url, {
    ...REQUEST_OPTIONS,
    responseType: 'response',
    maxBytes: 5 * 1024 * 1024
  })
  const blob = await response.blob()
  if (!blob.type.startsWith('image/')) throw new Error('Invalid home banner image type')

  const imageSrc = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  const image = new Image()
  image.src = imageSrc
  await image.decode()
  return imageSrc
}

async function loadAdImages(ads: readonly HomeAd[]): Promise<LoadedHomeAd[]> {
  const loaded = await Promise.all(
    ads.map(async ad => {
      try {
        return { ...ad, imageSrc: await loadImage(ad.imageUrl) }
      } catch {
        return null
      }
    })
  )
  return loaded.filter((ad): ad is LoadedHomeAd => ad !== null)
}

async function restoreCache(): Promise<void> {
  try {
    const values = await chrome.storage.local.get(CACHE_KEY)
    cachedAds = parseLoadedHomeAdList(values[CACHE_KEY], __APP_VERSION__)
  } catch {
    cachedAds = []
  }
}

async function storeCache(ads: readonly LoadedHomeAd[]): Promise<void> {
  cachedAds = ads
  try {
    if (ads.length) await chrome.storage.local.set({ [CACHE_KEY]: ads })
    else await chrome.storage.local.remove(CACHE_KEY)
  } catch {
    return
  }
}

export function readCachedHomeAds(): readonly LoadedHomeAd[] {
  return cachedAds
}

export async function loadHomeAds(onUpdate: (ads: readonly LoadedHomeAd[]) => void): Promise<void> {
  await (cacheReady ??= restoreCache())
  onUpdate(cachedAds)

  const nextAds = await refresh.run(async () => {
    const ads = await loadAdImages(await fetchHomeAds())
    await storeCache(ads)
    return ads
  })
  onUpdate(nextAds)
}
