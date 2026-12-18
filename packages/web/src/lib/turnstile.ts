/**
 * Cloudflare Turnstile on the feedback letter. Its script loads only when the feedback Worker
 * says Turnstile is on (lib/feedback-letter.ts, turnstileSiteKey); it then runs in the background
 * and asks for a click only when it can't tell on its own.
 */
import { useCallback, useEffect, useRef } from 'react'

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string
      action: string
      appearance: 'interaction-only'
      theme: 'light'
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
    }
  ): string
  reset(widget: string): void
  remove(widget: string): void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
let loading: Promise<TurnstileApi> | null = null

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL
    script.async = true
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile)
      else reject(new Error('Turnstile did not load'))
    }
    script.onerror = () => {
      loading = null
      script.remove()
      reject(new Error('Turnstile did not load'))
    }
    document.head.append(script)
  })
  return loading
}

/**
 * The widget for a site key (none while it's null): where it goes, the token once it has one
 * (waiting a little for it if needed), and a reset for after a letter is sent: each token works
 * once.
 */
export function useTurnstile(siteKey: string | null) {
  const container = useRef<HTMLDivElement>(null)
  const widget = useRef<string | null>(null)
  const token = useRef<string | null>(null)
  // Sends waiting for a token; they get null if Turnstile fails
  const waiting = useRef<((token: string | null) => void)[]>([])

  useEffect(() => {
    const element = container.current
    if (!siteKey || !element) return
    let cancelled = false
    const answer = (value: string | null) => {
      token.current = value
      waiting.current.splice(0).forEach(resolve => resolve(value))
    }
    loadTurnstile().then(
      api => {
        if (cancelled) return
        widget.current = api.render(element, {
          sitekey: siteKey,
          action: 'feedback-letter',
          appearance: 'interaction-only',
          theme: 'light',
          callback: answer,
          'expired-callback': () => {
            token.current = null
          },
          'error-callback': () => answer(null)
        })
      },
      () => {
        if (!cancelled) answer(null)
      }
    )
    return () => {
      cancelled = true
      if (widget.current) window.turnstile?.remove(widget.current)
      widget.current = null
      token.current = null
    }
  }, [siteKey])

  /** The current token, or the next one within `ms` milliseconds; null if none comes */
  const nextToken = useCallback((ms: number) => {
    if (token.current !== null) return Promise.resolve(token.current)
    return new Promise<string | null>(resolve => {
      const done = (value: string | null) => {
        window.clearTimeout(timer)
        resolve(value)
      }
      const timer = window.setTimeout(() => {
        waiting.current = waiting.current.filter(waiter => waiter !== done)
        resolve(null)
      }, ms)
      waiting.current.push(done)
    })
  }, [])

  const reset = useCallback(() => {
    token.current = null
    if (widget.current) window.turnstile?.reset(widget.current)
  }, [])

  return { container, nextToken, reset }
}
