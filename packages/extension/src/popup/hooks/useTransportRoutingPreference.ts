import { useCallback, useEffect, useRef, useState } from 'react'
import { transportProvider } from '@/config/private-transport'
import {
  parseTransportRouting,
  parseTransportRoutingReply,
  readTransportRoutingFromBackground
} from '@/infrastructure/transport/preferences'
import { type TransportRouteGroup, type TransportRouting } from '@/core/transport/protocol'
import { useTranslation } from '@/i18n'
import { SETTINGS_STORAGE_KEY } from '@/infrastructure/persistence/wallet-settings-storage'
import { toast } from '@/store/toast-store'

type RoutingChange =
  | { type: 'SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED'; enabled: boolean }
  | { type: 'SET_TRANSPORT_ROUTE_GROUP'; group: TransportRouteGroup; enabled: boolean }
  | { type: 'SET_TRANSPORT_PROVIDER'; providerId: string }

export function useTransportRoutingPreference() {
  const { t } = useTranslation()
  const [routing, setRouting] = useState<TransportRouting | null>(null)
  const provider = transportProvider(routing?.providerId)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const revision = useRef(0)

  const load = useCallback(async () => {
    const request = ++revision.current
    setLoading(true)
    try {
      const current = await readTransportRoutingFromBackground()
      if (request !== revision.current) return
      setRouting(current)
      setLoadError(false)
    } catch {
      if (request === revision.current) setLoadError(true)
    } finally {
      if (request === revision.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return
      revision.current += 1
      setLoading(false)
      try {
        setRouting(parseTransportRouting(changes[SETTINGS_STORAGE_KEY].newValue))
        setLoadError(false)
      } catch {
        setRouting(null)
        setLoadError(true)
      }
    }
    chrome.storage.onChanged.addListener(onChanged)
    void load()
    return () => {
      revision.current += 1
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [load])

  const disabled = !routing || loading || saving
  const toggleDisabled = disabled || (!provider && !routing?.enabled)
  const save = async (change: RoutingChange) => {
    if (disabled) return
    const request = ++revision.current
    setSaving(true)
    try {
      const response = await chrome.runtime.sendMessage(change)
      const next = parseTransportRoutingReply(response)
      if (request === revision.current) setRouting(next)
    } catch {
      toast.error(t('transport.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const toggle = (group?: TransportRouteGroup) => {
    if (toggleDisabled || !routing) return
    if (!group) {
      return save({ type: 'SET_TRANSPORT_PRIVATE_BROADCAST_ENABLED', enabled: !routing.enabled })
    }
    if (!routing.enabled || !provider) return
    return save({ type: 'SET_TRANSPORT_ROUTE_GROUP', group, enabled: !routing.groups[group] })
  }

  const selectProvider = (providerId: string) => {
    if (!transportProvider(providerId) || providerId === routing?.providerId) return
    return save({ type: 'SET_TRANSPORT_PROVIDER', providerId })
  }

  return {
    routing,
    provider,
    selectProvider,
    disabled,
    toggleDisabled,
    loading,
    loadError,
    load,
    toggle
  }
}
