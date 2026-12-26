import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'

interface CopyToastProps {
  show: boolean
  message?: string
  error?: boolean
  errorMessage?: string
}

export function CopyToast({ show, message, error = true, errorMessage }: CopyToastProps) {
  const { t } = useTranslation()
  if (!show) return null

  return createPortal(
    <div
      role={error ? 'alert' : 'status'}
      className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] animate-in fade-in slide-in-from-top-2 duration-200"
    >
      <div className="bg-card border border-white/10 rounded-lg px-4 py-2.5 flex items-center gap-2 shadow-lg">
        <Icon
          icon={error ? 'lucide:circle-alert' : 'lucide:check'}
          width={16}
          height={16}
          className={error ? 'text-destructive' : 'text-primary'}
        />
        <span className="text-sm font-medium">
          {error ? (errorMessage ?? t('common.copyFailed')) : (message ?? t('common.copied'))}
        </span>
      </div>
    </div>,
    document.body
  )
}

export function CopyFeedbackIcon({
  copied,
  width = 16,
  height = width,
  className
}: {
  copied: boolean
  width?: number
  height?: number
  className?: string
}) {
  return (
    <Icon
      icon={copied ? 'lucide:check' : 'lucide:copy'}
      width={width}
      height={height}
      className={className}
    />
  )
}

export function useCopyToClipboard() {
  const [showToast, setShowToast] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [copiedKeys, setCopiedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingClear = useRef<{ generation: number; dueAt: number } | null>(null)
  const attempt = useRef(0)
  const clearGeneration = useRef(0)
  const mounted = useRef(true)
  const requests = useRef(new Map<string, number>())

  const clearPendingTimer = () => {
    if (!clearTimer.current) return
    clearTimeout(clearTimer.current)
    clearTimer.current = null
  }

  const armClear = (plan: { generation: number; dueAt: number }) => {
    clearPendingTimer()
    pendingClear.current = plan
    const wait = Math.max(0, plan.dueAt - Date.now())
    clearTimer.current = setTimeout(() => {
      clearTimer.current = null
      if (!mounted.current || clearGeneration.current !== plan.generation) return
      if (pendingClear.current !== plan) return
      pendingClear.current = null
      // 延迟清空失败时保持安静，避免把已经过期的复制改成失败提示。
      void navigator.clipboard.writeText('').catch(() => {})
    }, wait)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      for (const timer of timers.current.values()) clearTimeout(timer)
      if (toastTimer.current) clearTimeout(toastTimer.current)
      clearPendingTimer()
    }
  }, [])

  const copyToClipboard = async (
    text: string,
    key = 'default',
    options?: { toastOnSuccess?: boolean; clearAfterMs?: number }
  ): Promise<boolean> => {
    const currentAttempt = ++attempt.current
    const currentRequest = (requests.current.get(key) ?? 0) + 1
    requests.current.set(key, currentRequest)
    const oldTimer = timers.current.get(key)
    if (oldTimer) clearTimeout(oldTimer)
    timers.current.delete(key)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = null
    // 新复制写完前先停掉旧的清空定时器，避免它清掉这次内容。写入失败再挂回原计划。
    clearPendingTimer()
    setShowToast(false)
    const stillCurrent = () =>
      mounted.current &&
      currentAttempt === attempt.current &&
      currentRequest === requests.current.get(key)
    try {
      await navigator.clipboard.writeText(text)
      if (!stillCurrent()) return true
      setCopyFailed(false)
      if (options?.toastOnSuccess) {
        setShowToast(true)
        toastTimer.current = setTimeout(() => {
          setShowToast(false)
          toastTimer.current = null
        }, 2000)
      }
      setCopiedKey(key)
      setCopiedKeys(current => new Set(current).add(key))
      timers.current.set(
        key,
        setTimeout(() => {
          setCopiedKeys(current => {
            const next = new Set(current)
            next.delete(key)
            return next
          })
          setCopiedKey(current => (current === key ? null : current))
          timers.current.delete(key)
        }, 2000)
      )
      const clearAfterMs = options?.clearAfterMs
      if (typeof clearAfterMs === 'number' && Number.isFinite(clearAfterMs) && clearAfterMs >= 0) {
        armClear({ generation: ++clearGeneration.current, dueAt: Date.now() + clearAfterMs })
      } else {
        pendingClear.current = null
      }
      return true
    } catch {
      if (stillCurrent()) {
        const displaced = pendingClear.current
        if (displaced) armClear(displaced)
        setCopiedKeys(current => {
          const next = new Set(current)
          next.delete(key)
          return next
        })
        setCopiedKey(current => (current === key ? null : current))
        setCopyFailed(true)
        setShowToast(true)
        toastTimer.current = setTimeout(() => {
          setShowToast(false)
          toastTimer.current = null
        }, 2000)
      }
      return false
    }
  }

  return {
    copyToClipboard,
    showToast,
    copiedKey,
    isCopied: (key = 'default') => copiedKeys.has(key),
    copyFailed
  }
}
