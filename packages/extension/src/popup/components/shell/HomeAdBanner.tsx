import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { useNavigate } from '../../provider/Router'
import { loadHomeAds, readCachedHomeAds } from '@/services/api/home-ad-client'
import { resolveHomeAdInternalPath, type LoadedHomeAd } from '@/services/api/home-ad-jump'

async function decodeImage(blob: Blob): Promise<string> {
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

const DRAG_THRESHOLD_PX = 40
const CLICK_SLOP_PX = 8
const AUTOPLAY_MS = 3000

function openHomeAd(
  ad: LoadedHomeAd,
  walletId: string | null,
  accountId: string | null,
  navigate: (path: string) => void
): void {
  if (ad.jump.kind === 'external') {
    window.open(ad.jump.url, '_blank', 'noopener,noreferrer')
    return
  }
  const path = resolveHomeAdInternalPath(ad.jump.path, walletId, accountId)
  if (path) navigate(path)
}

function HomeAdImage({ ad }: { readonly ad: LoadedHomeAd }) {
  return (
    <img
      src={ad.imageSrc}
      alt=""
      draggable={false}
      className="block max-h-24 w-full object-contain"
    />
  )
}

function homeAdAriaLabel(ad: LoadedHomeAd): string {
  return ad.title || ad.text ? `${ad.title}. ${ad.text}` : 'Advertisement'
}

function renderedHomeAdListKey(ads: readonly LoadedHomeAd[]): string {
  return JSON.stringify(
    ads.map(ad => [
      ad.title,
      ad.imageUrl,
      ad.jump.kind,
      ad.jump.kind === 'external' ? ad.jump.url : ad.jump.path
    ])
  )
}

function HomeAdCarousel({
  ads,
  hovered,
  onActivate
}: {
  readonly ads: readonly LoadedHomeAd[]
  readonly hovered: boolean
  readonly onActivate: (ad: LoadedHomeAd) => void
}) {
  const count = ads.length
  const slides = [ads[count - 1], ...ads, ads[0]]
  const adsKey = renderedHomeAdListKey(ads)
  const [index, setIndex] = useState(1)
  const [offset, setOffset] = useState(0)
  const [animate, setAnimate] = useState(true)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef(false)
  const paused = hovered || dragging

  useEffect(() => {
    setIndex(1)
    setOffset(0)
    setAnimate(false)
  }, [adsKey])

  useEffect(() => {
    if (animate) return
    const frame = requestAnimationFrame(() => setAnimate(true))
    return () => cancelAnimationFrame(frame)
  }, [animate])

  useEffect(() => {
    if (count <= 1 || paused) return
    const timerId = window.setTimeout(() => {
      setAnimate(true)
      setIndex(current => current + 1)
    }, AUTOPLAY_MS)
    return () => window.clearTimeout(timerId)
  }, [adsKey, count, index, paused])

  const finishDrag = (clientX: number) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    const delta = clientX - drag.startX
    setOffset(0)
    if (Math.abs(delta) >= DRAG_THRESHOLD_PX) {
      suppressClickRef.current = true
      setAnimate(true)
      setIndex(current => current + (delta < 0 ? 1 : -1))
      return
    }
    if (drag.moved || Math.abs(delta) > CLICK_SLOP_PX) {
      suppressClickRef.current = true
      return
    }
    suppressClickRef.current = true
    const ad = slides[index]
    if (ad) onActivate(ad)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, moved: false }
    suppressClickRef.current = false
    setDragging(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = event.clientX - drag.startX
    if (Math.abs(delta) > CLICK_SLOP_PX) drag.moved = true
    setOffset(delta)
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    finishDrag(event.clientX)
    setDragging(false)
  }

  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    suppressClickRef.current = true
    setOffset(0)
    setDragging(false)
  }

  return (
    <div
      className="touch-pan-y overflow-hidden"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <div
        className="flex"
        style={{
          transform: `translateX(calc(${-index * 100}% + ${offset}px))`,
          transition: animate && offset === 0 ? 'transform 200ms ease' : 'none'
        }}
        onTransitionEnd={() => {
          if (index === 0) {
            setAnimate(false)
            setIndex(count)
          } else if (index === count + 1) {
            setAnimate(false)
            setIndex(1)
          }
        }}
      >
        {slides.map((ad, slideIndex) => (
          <button
            key={`${slideIndex}:${ad.imageUrl}:${ad.title}`}
            type="button"
            aria-label={homeAdAriaLabel(ad)}
            className="block w-full shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            onClick={event => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false
                event.preventDefault()
                return
              }
              onActivate(ad)
            }}
          >
            <HomeAdImage ad={ad} />
          </button>
        ))}
      </div>
    </div>
  )
}

export function HomeAdBanner({
  walletId,
  accountId
}: {
  readonly walletId: string | null
  readonly accountId: string | null
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const [ads, setAds] = useState(readCachedHomeAds)
  const [dismissed, setDismissed] = useState(false)
  const [hovered, setHovered] = useState(false)

  useEffect(() => {
    let active = true
    void loadHomeAds(decodeImage, next => {
      if (active) setAds(next)
    }).catch(() => {})
    return () => {
      active = false
    }
  }, [])

  if (!ads.length || dismissed) return null

  const activate = (ad: LoadedHomeAd) => openHomeAd(ad, walletId, accountId, navigate)
  const ad = ads[0]

  return (
    <div
      className="relative mx-4 mb-3 shrink-0 overflow-hidden rounded-xl"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {ads.length === 1 ? (
        ad.jump.kind === 'external' ? (
          <a
            href={ad.jump.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={homeAdAriaLabel(ad)}
            className="block focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          >
            <HomeAdImage ad={ad} />
          </a>
        ) : (
          <button
            type="button"
            aria-label={homeAdAriaLabel(ad)}
            className="block w-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            onClick={() => activate(ad)}
          >
            <HomeAdImage ad={ad} />
          </button>
        )
      ) : (
        <HomeAdCarousel ads={ads} hovered={hovered} onActivate={activate} />
      )}
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={t('common.dismissAd')}
        className="absolute right-1 top-1 grid size-6 cursor-pointer place-items-center rounded-full bg-black/55 text-white/80 hover:text-white focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Icon icon="lucide:x" width={13} height={13} />
      </button>
    </div>
  )
}
