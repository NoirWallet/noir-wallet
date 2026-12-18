const IDLE_MS = 5 * 60_000
const REFRESH_MS = 5 * 60_000
const INPUT_EVENTS = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click']
const listeners = new Set<() => void>()
let idleTimer: ReturnType<typeof setTimeout> | undefined
let idleAt = Infinity
let active = false

export function isWalletPageActive(): boolean {
  return (
    typeof document === 'undefined' ||
    (document.visibilityState === 'visible' && Date.now() < idleAt)
  )
}

function publish() {
  const next = isWalletPageActive()
  if (next === active) return
  active = next
  for (const listener of listeners) listener()
}

function onActivity() {
  clearTimeout(idleTimer)
  if (document.visibilityState === 'visible') {
    idleAt = Date.now() + IDLE_MS
    idleTimer = setTimeout(publish, IDLE_MS)
  }
  publish()
}

export function watchWalletActivity(listener: () => void): () => void {
  if (!listeners.size) {
    document.addEventListener('visibilitychange', onActivity)
    for (const event of INPUT_EVENTS) {
      document.addEventListener(event, onActivity, { capture: true, passive: true })
    }
    onActivity()
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    clearTimeout(idleTimer)
    idleAt = Infinity
    document.removeEventListener('visibilitychange', onActivity)
    for (const event of INPUT_EVENTS) document.removeEventListener(event, onActivity, true)
  }
}

export function startWalletRefresh(): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  const refresh = () => {
    if (isWalletPageActive()) {
      void chrome.runtime.sendMessage({ type: 'REFRESH_ACTIVE_WALLET' }).catch(() => {})
    }
  }
  const update = () => {
    clearInterval(timer)
    if (!isWalletPageActive()) return
    refresh()
    timer = setInterval(refresh, REFRESH_MS)
  }
  const stop = watchWalletActivity(update)
  update()
  return () => {
    stop()
    clearInterval(timer)
  }
}
