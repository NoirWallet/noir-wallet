import type { MessageHandler } from '@/background/message-dispatch'

export type RuntimeRouteAuth = 'none' | 'session' | 'content'

export interface RuntimeRouteAction {
  readonly handler: MessageHandler
  readonly parsed: boolean
  readonly keepPayloadAction: boolean
  readonly restoreActionFrom?: string
}

export interface RuntimeRoute {
  readonly auth: RuntimeRouteAuth
  readonly actions: ReadonlyMap<string, RuntimeRouteAction>
}

const routes = new Map<
  string,
  { auth: RuntimeRouteAuth; actions: Map<string, RuntimeRouteAction> }
>()

export function runtimeRouteKey(action: string, chain: string): string {
  return `${action}\0${chain}`
}

export function registerRuntimeRoute(
  type: string,
  auth: RuntimeRouteAuth,
  action: string,
  chain: string,
  handler: MessageHandler,
  parsed = true,
  keepPayloadAction = false,
  restoreActionFrom?: string
): void {
  const existing = routes.get(type)
  if (existing && existing.auth !== auth) {
    throw new Error(`Runtime route auth mismatch: ${type}`)
  }
  const route = existing ?? { auth, actions: new Map<string, RuntimeRouteAction>() }
  const key = runtimeRouteKey(action, chain)
  if (route.actions.has(key)) {
    throw new Error(
      `Duplicate runtime route: ${type} action ${action || '(default)'} chain ${chain || '(default)'}`
    )
  }
  route.actions.set(key, {
    handler,
    parsed,
    keepPayloadAction,
    ...(restoreActionFrom ? { restoreActionFrom } : {})
  })
  routes.set(type, route)
}

export function lookupRuntimeRoute(type: string): RuntimeRoute | undefined {
  return routes.get(type)
}

export function retainHandlers(
  handlers: Readonly<Record<string, MessageHandler>>,
  handlerKeys: readonly string[]
): Record<string, MessageHandler> {
  const remove = new Set(handlerKeys)
  return Object.fromEntries(Object.entries(handlers).filter(([type]) => !remove.has(type)))
}
