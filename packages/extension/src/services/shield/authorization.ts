import { SHIELD_PROVIDERS } from './registry'
import type { ShieldAction, ShieldIntent, ShieldProviderId, ShieldScope } from './types'
import type { ShieldRuntime } from './runtime'

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null
}

export function readShieldScope(value: unknown): ShieldScope | null {
  const body = record(value)
  if (!body) return null
  const network = body.network
  const walletId = body.keyDomainId ?? body.walletId
  const accountId = body.accountId
  if (
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof walletId !== 'string' ||
    typeof accountId !== 'string'
  ) {
    return null
  }
  return { network, walletId, accountId }
}

export function readIntentScope(intent: ShieldIntent | undefined): ShieldScope | null {
  const scope = intent?.scope
  if (!scope) return null
  if (
    (scope.network !== 'mainnet' && scope.network !== 'testnet') ||
    !scope.walletId ||
    !scope.accountId
  ) {
    return null
  }
  return scope
}

export function shieldActionForRequest(value: unknown): ShieldAction {
  const operation = record(value)?.operation
  switch (operation) {
    case 'deposit':
      return 'shield'
    case 'withdraw':
      return 'unshield'
    case 'swap':
      return 'swap'
    case 'confidential-transfer':
      return 'send'
    default:
      return 'shield'
  }
}

export async function authorizeShieldAction(
  runtime: Pick<ShieldRuntime, 'assertScope' | 'readContext'>,
  provider: ShieldProviderId,
  action: ShieldAction,
  scope: ShieldScope
): Promise<void> {
  const definition = SHIELD_PROVIDERS[provider]
  if (!definition.availability.networks.includes(scope.network)) {
    throw new Error('Shield is unavailable in this network')
  }
  await runtime.assertScope(scope)
  const availability = definition.actionAvailability(action, await runtime.readContext())
  if (!availability.available) throw new Error('Shield action is unavailable for this account')
}

export function requireShieldAdapter(
  runtime: Pick<ShieldRuntime, 'adapters'>,
  provider: ShieldProviderId
) {
  const selected = runtime.adapters[provider]
  if (!selected) throw new Error('Shield is unavailable in this network')
  return selected
}
