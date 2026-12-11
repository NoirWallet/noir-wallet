import type { MessageHandler } from '@/background/message-dispatch'
import { registerRuntimeRoute, type RuntimeRouteAuth } from './routes'

export interface RuntimeRouteSpec {
  readonly type: string
  readonly auth: RuntimeRouteAuth
  readonly action: string
  readonly chain: string
  readonly handler: string
  readonly parsed: boolean
  readonly keepPayloadAction: boolean
  readonly restoreActionFrom?: string
}

export function bindRuntimeRoutes(
  handlers: Readonly<Record<string, MessageHandler>>,
  specs: readonly RuntimeRouteSpec[]
): void {
  for (const spec of specs) {
    const handler = handlers[spec.handler]
    if (!handler) {
      throw new Error(`Missing runtime handler ${spec.handler} for ${spec.type}`)
    }
    registerRuntimeRoute(
      spec.type,
      spec.auth,
      spec.action,
      spec.chain,
      handler,
      spec.parsed,
      spec.keepPayloadAction,
      spec.restoreActionFrom
    )
  }
}

export function routeHandlerKeys(specs: readonly RuntimeRouteSpec[]): string[] {
  return specs.map(spec => spec.handler)
}

export function bindPresentRuntimeRoutes(
  handlers: Readonly<Record<string, MessageHandler>>,
  specs: readonly RuntimeRouteSpec[]
): string[] {
  const present = specs.filter(spec => typeof handlers[spec.handler] === 'function')
  bindRuntimeRoutes(handlers, present)
  return routeHandlerKeys(present)
}
