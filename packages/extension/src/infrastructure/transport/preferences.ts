import { PRIVATE_TRANSPORT, defaultProvider, transportProvider } from '@/config/private-transport'
import {
  TRANSPORT_ROUTE_GROUPS,
  isTransportRouteGroup,
  transportPrewarmOrigins,
  transportRouteGroupSwitches,
  isTransportRouting,
  type TransportRouteGroup,
  type TransportRouting
} from '@/core/transport/protocol'
import {
  decodePersistedWalletSettings,
  withWalletSettingsLock,
  updatePersistedWalletSettings,
  SETTINGS_STORAGE_KEY
} from '@/infrastructure/persistence/wallet-settings-storage'

const TRANSPORT_PRIVATE_BROADCAST_SETTING = 'privateTransportEnabled'
/** The request groups the user routes through the private network once the main switch is on. */
const TRANSPORT_ROUTED_GROUPS_SETTING = 'privateTransportGroups'
const PROVIDER_SETTING = 'privateTransportProvider'

/** Settings the background commits; page snapshots of the wallet settings do not carry them. */
export const TRANSPORT_BACKGROUND_SETTINGS = Object.freeze([
  TRANSPORT_PRIVATE_BROADCAST_SETTING,
  TRANSPORT_ROUTED_GROUPS_SETTING,
  PROVIDER_SETTING
])

const NOTHING_ROUTED: TransportRouting = Object.freeze({
  providerId: '',
  enabled: false,
  groups: transportRouteGroupSwitches(() => false)
})

function routingState(raw: unknown) {
  const state = decodePersistedWalletSettings(raw)
  if (raw !== undefined && state === null) {
    throw new Error('Persisted wallet settings are corrupted')
  }
  const savedProvider = state?.[PROVIDER_SETTING]
  const providerId = savedProvider === undefined ? defaultProvider?.id : savedProvider
  if (typeof providerId !== 'string' || !providerId)
    throw new Error('Invalid private transport provider')
  const enabled = state?.[TRANSPORT_PRIVATE_BROADCAST_SETTING]
  const groups = state?.[TRANSPORT_ROUTED_GROUPS_SETTING]
  if (enabled === undefined && groups === undefined && savedProvider === undefined) {
    return { providerId, enabled: false, groups }
  }
  if (typeof enabled !== 'boolean') throw new Error('Invalid private routing preference')
  return { providerId, enabled, groups }
}

function parseTransportRoutedGroups({
  groups,
  enabled
}: ReturnType<typeof routingState>): TransportRouteGroup[] {
  if (Array.isArray(groups) && groups.every(isTransportRouteGroup)) return groups
  if (!enabled) return []
  throw new Error('Persisted transport route groups are invalid')
}

export function parseTransportRouting(raw: unknown): TransportRouting {
  const state = routingState(raw)
  const routed = parseTransportRoutedGroups(state)
  return {
    providerId: state.providerId,
    enabled: state.enabled,
    groups: transportRouteGroupSwitches(group => routed.includes(group))
  }
}

/** Nothing is routed in a build without the tunnel. */
export async function readTransportRouting(): Promise<TransportRouting> {
  if (!PRIVATE_TRANSPORT.available) return NOTHING_ROUTED
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  return parseTransportRouting(stored[SETTINGS_STORAGE_KEY])
}

function updateRouting(
  patch: (state: ReturnType<typeof routingState>) => Record<string, unknown> | null
) {
  return withWalletSettingsLock(async () => {
    const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY)
    const raw = stored[SETTINGS_STORAGE_KEY]
    const changes = patch(routingState(raw))
    const next = changes ? updatePersistedWalletSettings(raw, changes) : raw
    const routing = parseTransportRouting(next)
    if (changes) await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next })
    return routing
  })
}

export function writeTransportRouteGroup(group: TransportRouteGroup, routed: boolean) {
  return updateRouting(state => {
    const chosen = parseTransportRoutedGroups(state)
    return {
      [TRANSPORT_PRIVATE_BROADCAST_SETTING]: state.enabled,
      [TRANSPORT_ROUTED_GROUPS_SETTING]: TRANSPORT_ROUTE_GROUPS.filter(name =>
        name === group ? routed : chosen.includes(name)
      )
    }
  })
}

export function writeTransportPrivateBroadcastEnabled(enabled: boolean) {
  return updateRouting(({ providerId }) => {
    if (enabled && !transportProvider(providerId)) throw new Error('Private transport unavailable')
    return {
      [PROVIDER_SETTING]: providerId,
      [TRANSPORT_PRIVATE_BROADCAST_SETTING]: enabled,
      ...(enabled ? { [TRANSPORT_ROUTED_GROUPS_SETTING]: TRANSPORT_ROUTE_GROUPS } : {})
    }
  })
}

export async function writeTransportProvider(providerId: string) {
  if (!transportProvider(providerId)) throw new Error('Invalid private transport provider')
  let changed = false
  const routing = await updateRouting(state => {
    if (providerId === state.providerId) return null
    changed = true
    return {
      [PROVIDER_SETTING]: providerId,
      [TRANSPORT_PRIVATE_BROADCAST_SETTING]: state.enabled
    }
  })
  return { routing, changed }
}

export async function transportSendTimeout(): Promise<{ sendTimeoutMs?: number }> {
  const routed = await readTransportRouting().then(
    routing => routing.enabled && routing.groups.broadcast,
    () => PRIVATE_TRANSPORT.available
  )
  return routed ? { sendTimeoutMs: PRIVATE_TRANSPORT.zeroIndexerSendTimeoutMs } : {}
}

/** The offscreen document has no storage access and asks the background before each request. */
export async function readTransportRoutingFromBackground(): Promise<TransportRouting> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GET_TRANSPORT_PRIVATE_BROADCAST_ENABLED'
  })
  return parseTransportRoutingReply(response)
}

export function parseTransportRoutingReply(response: unknown): TransportRouting {
  if (!isTransportRouting(response) || !('success' in response) || response.success !== true) {
    throw new Error('Private broadcast preference is unavailable')
  }
  const { enabled, groups, providerId } = response
  return { enabled, groups, providerId }
}

/** Destinations to prove before a broadcast, as the background resolves them; empty while off. */
export async function readTransportPrewarmOriginsFromBackground(): Promise<string[]> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GET_TRANSPORT_PREWARM_ORIGINS'
  })
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Private broadcast destinations are unavailable')
  }
  const result = response as Record<string, unknown>
  if (result.success !== true || !Array.isArray(result.origins)) {
    throw new Error('Private broadcast destinations are unavailable')
  }
  return transportPrewarmOrigins(result.origins)
}
